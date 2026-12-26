import { useEffect, useMemo, useState } from 'react';
import {
  IMAGE_DESIGN_NOTICE,
  hasPermission,
  type CadSessionDto,
  type ImageDesignProductType,
  type ImageDesignProposalDto,
  type MaterialProfileDto,
  type ProjectDto,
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
  const plate = inferred[0]!;
  return [
    {
      role: 'Plate',
      materialId: plate.materialId,
      stock: plate.stock,
      thicknessMm: String(plate.thicknessMm),
      screws: draftScrews(),
    },
  ];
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

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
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
    const dims = [widthMm, heightMm, depthMm].map(Number);
    if (dims.some((n) => !Number.isFinite(n) || n <= 0)) return false;
    return parts.every((part) => {
      const screws = readScrews(part.screws);
      return (
        part.materialId &&
        part.stock.trim() &&
        Number(part.thicknessMm) > 0 &&
        screws.success &&
        screws.data.mode !== 'unspecified'
      );
    });
  }, [proposal, confirmed, widthMm, heightMm, depthMm, parts]);

  async function propose(file: File) {
    if (!canWrite || busy) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) && file.type !== '') {
      setFailure('Drop a PNG, JPEG or WebP image.');
      return;
    }
    setFailure(undefined);
    setSession(undefined);
    setBusy('Reading the image locally…');
    try {
      const nextPreview = URL.createObjectURL(file);
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextPreview;
      });
      const dataBase64 = base64(await file.arrayBuffer());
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
      setFailure(message(error, 'Couldn’t read that image. Try another PNG, JPEG or WebP file.'));
    } finally {
      setBusy(undefined);
    }
  }

  function changeProductType(next: ImageDesignProductType) {
    if (!proposal) return;
    setProductType(next);
    setParts(draftsFromProposal(proposal, next));
    setDepthMm(next === 'dimensional_sign' ? '65' : parts[0]?.thicknessMm || '3');
    setConfirmed(false);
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

  if (!canWrite) {
    return (
      <div className="sc-state">
        <strong>Image-to-design is a designer action</strong>
        <p>Ask a designer to drop an image, confirm manufacturing data and prepare CAD.</p>
      </div>
    );
  }

  return (
    <div className="sc-image-design">
      <section className="studio-card sc-image-drop">
        <h3>Drop a sign or product image</h3>
        <p>
          Use a generated concept or a shop photo. Studio reads the file on this server and proposes
          a starting template. It does not trace exact cut geometry from the picture.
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
                <figure>
                  <img src={previewUrl} alt={`Uploaded design ${proposal.filename}`} />
                  <figcaption>
                    {proposal.filename} · {proposal.widthPx} × {proposal.heightPx} px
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
                    <dd>
                      {inferred.productType === 'flat_sign' ? 'Flat sign' : 'Dimensional sign'}
                    </dd>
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
                    <dt>Artwork</dt>
                    <dd>No lettering was read from the image. Type confirmed copy if needed.</dd>
                  </div>
                  <div>
                    <dt>Hardware</dt>
                    <dd>{inferred.suggestedHardware}</dd>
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

            {parts.map((part, index) => (
              <fieldset key={part.role} className="sc-part-confirm">
                <legend>{part.role} · confirmed stock, finish and hardware</legend>
                <label>
                  Finish
                  <select
                    value={part.materialId}
                    onChange={(e) => {
                      const materialId = e.target.value;
                      setParts((current) =>
                        current.map((item, i) => (i === index ? { ...item, materialId } : item)),
                      );
                      setConfirmed(false);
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
                      setParts((current) =>
                        current.map((item, i) => (i === index ? { ...item, stock } : item)),
                      );
                      setConfirmed(false);
                    }}
                  />
                </label>
                <GaugeField
                  gauges={
                    materials.find((material) => material.id === part.materialId)
                      ?.thicknessOptionsMm ?? []
                  }
                  value={part.thicknessMm}
                  onChange={(thicknessMm) => {
                    setParts((current) =>
                      current.map((item, i) => (i === index ? { ...item, thicknessMm } : item)),
                    );
                    setConfirmed(false);
                  }}
                />
                <ScrewFields
                  draft={part.screws}
                  onChange={(screws) => {
                    setParts((current) =>
                      current.map((item, i) => (i === index ? { ...item, screws } : item)),
                    );
                    setConfirmed(false);
                  }}
                />
              </fieldset>
            ))}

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
