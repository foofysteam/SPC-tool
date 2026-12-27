import { useEffect, useMemo, useState } from 'react';
import {
  IMAGE_DESIGN_NOTICE,
  buildImageDesignSchema,
  createScratchDesignSchema,
  defaultDepthMmForProduct,
  hasPermission,
  isDimensionalProduct,
  isSignProduct,
  productTypeLabel,
  type CadSessionDto,
  type ImageDesignProductType,
  type ImageDesignProposalDto,
  type MaterialProfileDto,
  type ProjectDto,
  type ScratchStartingSolid,
} from '@spc/shared';
import { StudioFilePicker } from '../components/StudioFilePicker';
import {
  draftScrews,
  GaugeField,
  readScrews,
  ScrewFields,
  type ScrewDraft,
} from '../components/studio/SpecFields';
import { ApiRequestError, cadApi, imageDesignApi } from '../lib/api';
import { useAuth } from '../state/auth';
import './image-design.css';

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

type PartDraft = {
  role: string;
  materialId: string;
  stock: string;
  thicknessMm: string;
  screws: ScrewDraft;
};

function message(error: unknown, fallback: string) {
  if (error instanceof ApiRequestError) return error.message;
  return fallback;
}

function base64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function confirmedParts(parts: PartDraft[]) {
  return parts.map((part) => {
    const screws = readScrews(part.screws);
    if (!screws.success || screws.data.mode === 'unspecified') return undefined;
    return {
      materialId: part.materialId,
      spec: {
        stock: part.stock.trim(),
        thicknessMm: Number(part.thicknessMm),
        screws: screws.data,
      },
    };
  });
}

function draftsFromProposal(
  proposal: ImageDesignProposalDto,
  productType: ImageDesignProductType,
): PartDraft[] {
  const inferred = proposal.inferred.suggestedMaterials;
  if (productType === 'dimensional_sign') {
    const cabinet = inferred.find((item) => item.role === 'cabinet') ?? inferred[0]!;
    const face = inferred.find((item) => item.role === 'face') ?? inferred.at(-1)!;
    return [
      {
        role: 'Cabinet',
        materialId: cabinet.materialId,
        stock: cabinet.stock,
        thicknessMm: String(cabinet.thicknessMm),
        screws: draftScrews(),
      },
      {
        role: 'Face',
        materialId: face.materialId,
        stock: face.stock,
        thicknessMm: String(face.thicknessMm),
        screws: { mode: 'none', size: '', count: '', lengthMm: '' },
      },
    ];
  }
  const body = inferred[0]!;
  return [
    {
      role: productType === 'dimensional_object' ? 'Body' : 'Plate',
      materialId: body.materialId,
      stock: body.stock,
      thicknessMm: String(body.thicknessMm),
      screws: draftScrews(),
    },
  ];
}

function scratchDraft(startingSolid: ScratchStartingSolid): PartDraft[] {
  if (startingSolid === 'blank_box') {
    return [
      {
        role: 'Body',
        materialId: 'powder_coat_black',
        stock: 'Powder coated aluminum',
        thicknessMm: '2',
        screws: draftScrews(),
      },
    ];
  }
  return [
    {
      role: 'Plate',
      materialId: 'brushed_aluminum',
      stock: 'Aluminum sheet',
      thicknessMm: '3',
      screws: draftScrews(),
    },
  ];
}

function PartConfirmFields({
  parts,
  materials,
  onChange,
}: {
  parts: PartDraft[];
  materials: MaterialProfileDto[];
  onChange: (next: PartDraft[]) => void;
}) {
  return (
    <>
      {parts.map((part, index) => (
        <fieldset key={`${part.role}-${index}`} className="sc-part-confirm">
          <legend>{part.role} · confirmed stock, finish and hardware</legend>
          <label>
            Finish
            <select
              value={part.materialId}
              onChange={(e) => {
                const materialId = e.target.value;
                onChange(parts.map((item, i) => (i === index ? { ...item, materialId } : item)));
              }}
            >
              {(materials.length
                ? materials
                : [{ id: part.materialId, name: part.materialId }]
              ).map((material) => (
                <option key={material.id} value={material.id}>
                  {material.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Stock
            <input
              type="text"
              maxLength={40}
              value={part.stock}
              onChange={(e) => {
                const stock = e.target.value;
                onChange(parts.map((item, i) => (i === index ? { ...item, stock } : item)));
              }}
            />
          </label>
          <GaugeField
            gauges={
              materials.find((material) => material.id === part.materialId)?.thicknessOptionsMm ??
              []
            }
            value={part.thicknessMm}
            onChange={(thicknessMm) => {
              onChange(parts.map((item, i) => (i === index ? { ...item, thicknessMm } : item)));
            }}
          />
          <ScrewFields
            draft={part.screws}
            onChange={(screws) => {
              onChange(parts.map((item, i) => (i === index ? { ...item, screws } : item)));
            }}
          />
        </fieldset>
      ))}
    </>
  );
}

export function ImageDesignWorkspace({
  project,
  onOpenCad,
  onOpenOutputs,
}: {
  project: ProjectDto;
  onOpenCad: (sessionId: string) => void;
  onOpenOutputs: (sessionId: string) => void;
}) {
  const role = useAuth((s) => s.user!.role);
  const authed = useAuth((s) => s.authed);
  const canWrite = hasPermission(role, 'cad:write');
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [proposal, setProposal] = useState<ImageDesignProposalDto>();
  const [productType, setProductType] = useState<ImageDesignProductType>('flat_sign');
  const [widthMm, setWidthMm] = useState('');
  const [heightMm, setHeightMm] = useState('');
  const [depthMm, setDepthMm] = useState('');
  const [artworkText, setArtworkText] = useState('');
  const [parts, setParts] = useState<PartDraft[]>([]);
  const [materials, setMaterials] = useState<MaterialProfileDto[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [session, setSession] = useState<CadSessionDto>();
  const [startingSolid, setStartingSolid] = useState<ScratchStartingSolid>('blank_plate');
  const [scratchName, setScratchName] = useState('');
  const [scratchWidthMm, setScratchWidthMm] = useState('400');
  const [scratchHeightMm, setScratchHeightMm] = useState('280');
  const [scratchDepthMm, setScratchDepthMm] = useState('8');
  const [scratchParts, setScratchParts] = useState<PartDraft[]>(() => scratchDraft('blank_plate'));
  const [scratchConfirmed, setScratchConfirmed] = useState(false);

  useEffect(() => {
    return () => {
      if (previewUrl?.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  useEffect(() => {
    if (!canWrite) return;
    let mounted = true;
    authed((token) => cadApi.getMaterials(token)).then(
      ({ materials: items }) => {
        if (mounted) setMaterials(items);
      },
      () => {
        if (mounted) setMaterials([]);
      },
    );
    return () => {
      mounted = false;
    };
  }, [authed, canWrite]);

  const inferred = proposal?.inferred;
  const readyToBuild = useMemo(() => {
    if (!proposal || !confirmed) return false;
    const parsedParts = confirmedParts(parts);
    if (parsedParts.some((part) => !part)) return false;
    return buildImageDesignSchema.safeParse({
      assetId: proposal.assetId,
      productType,
      widthMm: Number(widthMm),
      heightMm: Number(heightMm),
      depthMm: Number(depthMm),
      artworkText: artworkText.trim() || undefined,
      manufacturingConfirmed: true,
      parts: parsedParts,
    }).success;
  }, [proposal, confirmed, productType, widthMm, heightMm, depthMm, artworkText, parts]);

  const readyToScratch = useMemo(() => {
    if (!scratchConfirmed) return false;
    const parsedParts = confirmedParts(scratchParts);
    if (parsedParts.some((part) => !part)) return false;
    return createScratchDesignSchema.safeParse({
      startingSolid,
      name: scratchName.trim() || undefined,
      widthMm: Number(scratchWidthMm),
      heightMm: Number(scratchHeightMm),
      depthMm: Number(scratchDepthMm),
      manufacturingConfirmed: true,
      parts: parsedParts,
    }).success;
  }, [
    scratchConfirmed,
    scratchParts,
    startingSolid,
    scratchName,
    scratchWidthMm,
    scratchHeightMm,
    scratchDepthMm,
  ]);

  async function propose(file: File) {
    if (!canWrite || busy) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) && file.type !== '') {
      setFailure('Drop a PNG, JPEG or WebP image.');
      return;
    }
    if (!file.size || file.size > MAX_UPLOAD_BYTES) {
      setFailure('Choose a non-empty PNG, JPEG or WebP no larger than 25 MiB.');
      return;
    }
    setFailure(undefined);
    setSession(undefined);
    setProposal(undefined);
    setParts([]);
    setConfirmed(false);
    setArtworkText('');
    setWidthMm('');
    setHeightMm('');
    setDepthMm('');
    setBusy('Reading the image locally…');
    setPreviewUrl(URL.createObjectURL(file));
    try {
      const buffer = await file.arrayBuffer();
      const dataBase64 = base64(buffer);
      const { proposal: next } = await authed((token) =>
        imageDesignApi.propose(token, project.id, {
          filename: file.name,
          mimeType: file.type || 'application/octet-stream',
          dataBase64,
        }),
      );
      setProposal(next);
      setProductType(next.inferred.productType);
      setWidthMm(String(next.inferred.widthMm));
      setHeightMm(String(next.inferred.heightMm));
      setDepthMm(String(next.inferred.depthMm));
      setArtworkText('');
      setParts(draftsFromProposal(next, next.inferred.productType));
      setConfirmed(false);
    } catch (error) {
      setPreviewUrl(undefined);
      setFailure(message(error, 'Couldn’t read that image. Try another PNG, JPEG or WebP file.'));
    } finally {
      setBusy(undefined);
    }
  }

  function changeProductType(next: ImageDesignProductType) {
    if (!proposal) return;
    setProductType(next);
    setParts(draftsFromProposal(proposal, next));
    setDepthMm(
      next === proposal.inferred.productType
        ? String(proposal.inferred.depthMm)
        : String(defaultDepthMmForProduct(next)),
    );
    setConfirmed(false);
  }

  function changeStartingSolid(next: ScratchStartingSolid) {
    setStartingSolid(next);
    setScratchParts(scratchDraft(next));
    if (next === 'blank_box') {
      setScratchWidthMm('300');
      setScratchHeightMm('200');
      setScratchDepthMm('80');
    } else {
      setScratchWidthMm('400');
      setScratchHeightMm('280');
      setScratchDepthMm('8');
    }
    setScratchConfirmed(false);
  }

  async function build() {
    if (!proposal || !readyToBuild || busy) return;
    setFailure(undefined);
    setBusy('Building an editable CAD model from confirmed manufacturing data…');
    try {
      const { session: created } = await authed((token) =>
        imageDesignApi.build(token, project.id, {
          assetId: proposal.assetId,
          productType,
          widthMm: Number(widthMm),
          heightMm: Number(heightMm),
          depthMm: Number(depthMm),
          artworkText: artworkText.trim() || undefined,
          manufacturingConfirmed: true,
          parts: parts.map((part) => {
            const screws = readScrews(part.screws);
            if (!screws.success) throw new Error('Confirm hardware');
            return {
              materialId: part.materialId,
              spec: {
                stock: part.stock.trim(),
                thicknessMm: Number(part.thicknessMm),
                screws: screws.data,
              },
            };
          }),
        }),
      );
      setSession(created);
    } catch (error) {
      setFailure(
        message(error, 'Couldn’t build the model. Confirmed values were not saved as CAD.'),
      );
    } finally {
      setBusy(undefined);
    }
  }

  async function buildScratch() {
    if (!readyToScratch || busy) return;
    setFailure(undefined);
    setBusy('Building an editable starting solid from confirmed manufacturing data…');
    try {
      const { session: created } = await authed((token) =>
        imageDesignApi.scratch(token, project.id, {
          startingSolid,
          name: scratchName.trim() || undefined,
          widthMm: Number(scratchWidthMm),
          heightMm: Number(scratchHeightMm),
          depthMm: Number(scratchDepthMm),
          manufacturingConfirmed: true,
          parts: scratchParts.map((part) => {
            const screws = readScrews(part.screws);
            if (!screws.success) throw new Error('Confirm hardware');
            return {
              materialId: part.materialId,
              spec: {
                stock: part.stock.trim(),
                thicknessMm: Number(part.thicknessMm),
                screws: screws.data,
              },
            };
          }),
        }),
      );
      setSession(created);
    } catch (error) {
      setFailure(
        message(
          error,
          'Couldn’t build the starting solid. Confirmed values were not saved as CAD.',
        ),
      );
    } finally {
      setBusy(undefined);
    }
  }

  if (!canWrite) {
    return (
      <div className="sc-state">
        <strong>Design creation is a designer action</strong>
        <p>Ask a designer to start a model, confirm manufacturing data and prepare CAD.</p>
      </div>
    );
  }

  return (
    <div className="sc-image-design">
      <section className="studio-card sc-scratch-start">
        <h3>Start a design from scratch</h3>
        <p>
          Begin with a simple plate or box, not a sign template. Set the size, material, thickness
          and hardware, then edit geometry and export fabrication files the same way as other CAD
          sessions.
        </p>
        <div className="sc-confirm-grid">
          <label>
            Starting solid
            <select
              value={startingSolid}
              onChange={(e) => changeStartingSolid(e.target.value as ScratchStartingSolid)}
            >
              <option value="blank_plate">Blank plate</option>
              <option value="blank_box">Blank box</option>
            </select>
          </label>
          <label>
            Design name
            <input
              type="text"
              maxLength={160}
              value={scratchName}
              placeholder="Optional"
              onChange={(e) => {
                setScratchName(e.target.value);
                setScratchConfirmed(false);
              }}
            />
          </label>
          <label>
            Scratch width (mm)
            <input
              type="number"
              min="1"
              max="25000"
              value={scratchWidthMm}
              onChange={(e) => {
                setScratchWidthMm(e.target.value);
                setScratchConfirmed(false);
              }}
            />
          </label>
          <label>
            Scratch height (mm)
            <input
              type="number"
              min="1"
              max="25000"
              value={scratchHeightMm}
              onChange={(e) => {
                setScratchHeightMm(e.target.value);
                setScratchConfirmed(false);
              }}
            />
          </label>
          <label>
            Scratch depth (mm)
            <input
              type="number"
              min="1"
              max="25000"
              value={scratchDepthMm}
              onChange={(e) => {
                setScratchDepthMm(e.target.value);
                setScratchConfirmed(false);
              }}
            />
          </label>
        </div>
        <PartConfirmFields
          parts={scratchParts}
          materials={materials}
          onChange={(next) => {
            setScratchParts(next);
            setScratchConfirmed(false);
          }}
        />
        <label className="sc-confirm-check">
          <input
            type="checkbox"
            checked={scratchConfirmed}
            onChange={(e) => setScratchConfirmed(e.target.checked)}
          />
          I confirm these from-scratch dimensions, materials, thickness and hardware.
        </label>
        <button
          type="button"
          className="btn"
          disabled={!readyToScratch || !!busy}
          onClick={() => void buildScratch()}
        >
          Build from scratch
        </button>
      </section>

      <section className="studio-card sc-image-drop">
        <h3>Drop a design image</h3>
        <p>
          Use a generated concept or a shop photo of a sign or another object. Studio reads the
          visible pixels on this server and proposes a starting CAD solid. It does not reconstruct
          exact 3D geometry, hidden construction, or surveyed size from one picture.
        </p>
        <StudioFilePicker
          label="Choose image"
          hint="PNG, JPEG or WebP · drop onto this card"
          kind="image"
          accept="image/png,image/jpeg,image/webp"
          disabled={!!busy}
          onFile={propose}
        />
      </section>

      {busy && (
        <p className="sc-state" role="status">
          {busy}
        </p>
      )}
      {failure && (
        <p className="sc-state error" role="alert">
          {failure}
        </p>
      )}

      {proposal && inferred && (
        <>
          <section className="studio-card sc-image-review">
            <h3>Review the proposal</h3>
            <p className="sc-image-notice">{proposal.notice}</p>
            <div className="sc-image-review-grid">
              {previewUrl && (
                <figure className="sc-image-preview">
                  <div className="sc-image-preview-frame">
                    <img src={previewUrl} alt={`Uploaded design ${proposal.filename}`} />
                    <svg
                      className="sc-image-overlay"
                      viewBox={`0 0 ${proposal.widthPx} ${proposal.heightPx}`}
                      aria-hidden="true"
                    >
                      <rect
                        x={inferred.signBoundsPx.x}
                        y={inferred.signBoundsPx.y}
                        width={inferred.signBoundsPx.width}
                        height={inferred.signBoundsPx.height}
                      />
                      {inferred.artworkRegions.map((region, index) => (
                        <rect
                          key={`${region.x}-${region.y}-${index}`}
                          className="sc-image-artwork"
                          x={inferred.faceBoundsPx.x + region.x * inferred.faceBoundsPx.width}
                          y={inferred.faceBoundsPx.y + region.y * inferred.faceBoundsPx.height}
                          width={region.width * inferred.faceBoundsPx.width}
                          height={region.height * inferred.faceBoundsPx.height}
                        />
                      ))}
                    </svg>
                  </div>
                  <figcaption>
                    {proposal.filename} · {proposal.widthPx} × {proposal.heightPx} px · actual
                    uploaded image
                  </figcaption>
                </figure>
              )}
              <div>
                <p>
                  <strong>Analyzer:</strong> local deterministic reading. Live AI was not used.
                </p>
                <dl className="sc-inferred">
                  <div>
                    <dt>Inferred product</dt>
                    <dd>{productTypeLabel(inferred.productType)}</dd>
                  </div>
                  <div>
                    <dt>Why</dt>
                    <dd>{inferred.productTypeReason}</dd>
                  </div>
                  <div>
                    <dt>Inferred size</dt>
                    <dd>
                      {inferred.widthMm} × {inferred.heightMm} × {inferred.depthMm} mm, using an
                      assumed {inferred.assumedWidthMm} mm width from pixel aspect. Not a measured
                      size.
                    </dd>
                  </div>
                  <div>
                    <dt>Inferred colours</dt>
                    <dd>{inferred.colorsHex.join(', ') || 'None sampled'}</dd>
                  </div>
                  <div>
                    <dt>Inferred shape</dt>
                    <dd>
                      {inferred.outline === 'rounded_rectangle' ? 'Rounded rectangle' : 'Rectangle'}
                      {inferred.nestedFrame ? ' with a nested face frame' : ' face'}.{' '}
                      {isSignProduct(inferred.productType) ? 'Sign' : 'Object'} bounds{' '}
                      {inferred.signBoundsPx.width} × {inferred.signBoundsPx.height} px. Not a
                      surveyed outline.
                    </dd>
                  </div>
                  <div>
                    <dt>Inferred artwork</dt>
                    <dd>
                      {inferred.artworkRegions.length
                        ? `${inferred.artworkRegions.length} visible mark${inferred.artworkRegions.length === 1 ? '' : 's'} read from the pixels. Lettering was not recognised; type confirmed copy if needed.`
                        : 'No distinct artwork marks were read from the pixels. Type confirmed copy if needed.'}
                    </dd>
                  </div>
                  <div>
                    <dt>Hardware</dt>
                    <dd>{inferred.suggestedHardware}</dd>
                  </div>
                  <div>
                    <dt>Conversion limit</dt>
                    <dd>
                      Studio starts from a{' '}
                      {isDimensionalProduct(inferred.productType)
                        ? inferred.productType === 'dimensional_sign'
                          ? 'lightbox template'
                          : 'blank box'
                        : inferred.productType === 'flat_sign'
                          ? 'plate template'
                          : 'blank plate'}
                      . Visible marks become editable starting features. This is not a full 3D
                      reconstruction.
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          </section>

          <section className="studio-card">
            <h3>Confirm manufacturing data</h3>
            <p>
              These values become the CAD envelope and fabrication notes. They replace the inferred
              proposal.
            </p>
            <div className="sc-confirm-grid">
              <label>
                Product type
                <select
                  value={productType}
                  onChange={(e) => changeProductType(e.target.value as ImageDesignProductType)}
                >
                  <option value="flat_sign">Flat sign · plate template</option>
                  <option value="dimensional_sign">Dimensional sign · lightbox template</option>
                  <option value="flat_object">Flat object · blank plate</option>
                  <option value="dimensional_object">Dimensional object · blank box</option>
                </select>
              </label>
              <label>
                Confirmed width (mm)
                <input
                  type="number"
                  min="1"
                  max="25000"
                  value={widthMm}
                  onChange={(e) => {
                    setWidthMm(e.target.value);
                    setConfirmed(false);
                  }}
                />
              </label>
              <label>
                Confirmed height (mm)
                <input
                  type="number"
                  min="1"
                  max="25000"
                  value={heightMm}
                  onChange={(e) => {
                    setHeightMm(e.target.value);
                    setConfirmed(false);
                  }}
                />
              </label>
              <label>
                Confirmed depth (mm)
                <input
                  type="number"
                  min="1"
                  max="25000"
                  value={depthMm}
                  onChange={(e) => {
                    setDepthMm(e.target.value);
                    setConfirmed(false);
                  }}
                />
              </label>
              <label className="sc-artwork">
                Confirmed artwork text
                <input
                  type="text"
                  maxLength={200}
                  value={artworkText}
                  placeholder="Optional · not read from the image"
                  onChange={(e) => setArtworkText(e.target.value)}
                />
              </label>
            </div>

            <PartConfirmFields
              parts={parts}
              materials={materials}
              onChange={(next) => {
                setParts(next);
                setConfirmed(false);
              }}
            />

            <label className="sc-confirm-check">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              I confirm these manufacturing dimensions, materials, thickness and hardware. The image
              did not determine exact geometry.
            </label>
            <button
              type="button"
              className="btn"
              disabled={!readyToBuild || !!busy}
              onClick={() => void build()}
            >
              Build editable model
            </button>
          </section>
        </>
      )}

      {session && (
        <section className="studio-card sc-image-next">
          <h3>Editable model ready</h3>
          <p>
            {session.name} uses the confirmed envelope {session.metadata.bbox.size.join(' × ')} mm.
            Edit cutouts and finishes in CAD, then export fabrication drawings. Those files are shop
            review sheets, not verified CNC paths.
          </p>
          <div className="row-gap">
            <button type="button" className="btn" onClick={() => onOpenCad(session.id)}>
              Edit geometry
            </button>
            <button type="button" className="btn ghost" onClick={() => onOpenOutputs(session.id)}>
              Export fabrication files
            </button>
          </div>
        </section>
      )}
      <p className="small muted">{IMAGE_DESIGN_NOTICE}</p>
    </div>
  );
}
