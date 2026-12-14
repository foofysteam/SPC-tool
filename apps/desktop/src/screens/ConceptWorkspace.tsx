import { lazy, Suspense, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  filterCompatibleOptions,
  formatScrews,
  stockThicknessSchema,
  type AssetDto,
  type AssetKind,
  type ConceptDto,
  type DfmCheckInput,
  type DfmReport,
  type GenerateConceptRequest,
  type KbSnapshotDto,
  type ProjectDto,
  type ScaleCalibrationInput,
  type ScaleCalibrationResult,
  type ShopProcessId,
} from '@spc/shared';
import { MAX_CONCEPT_PDF_PAGES, PdfIngestPanel } from '../components/PdfIngestPanel';
import { ScaleCalibrator } from '../components/ScaleCalibrator';
import { StudioFilePicker } from '../components/StudioFilePicker';
import { draftScrews, GaugeField, readScrews, ScrewFields } from '../components/studio/SpecFields';
import { ViewportBoundary } from '../components/ViewportBoundary';
import { ApiRequestError, assetsApi, conceptsApi, dfmApi, kbApi } from '../lib/api';
import { API_URL } from '../lib/config';
import { useIncludedReferences } from '../lib/use-included-references';
import { useAuth } from '../state/auth';
import './concepts.css';

const Viewport = lazy(() => import('../components/Viewport'));
// The integration viewport uses a mode discriminator; the original image-only viewport ignores it.
const conceptViewportMode = { mode: 'concept' } as const;
const PANELS = [
  ['concepts', 'Concepts'],
  ['references', 'References'],
  ['site', 'Site scale'],
  ['pdf', 'Brand PDF'],
  ['mockup', '3D mockup'],
] as const;
type Panel = (typeof PANELS)[number][0];
const UPLOADS = {
  site_photo: 'site photo',
  brand_pdf: 'brand PDF',
  brand_logo: 'logo',
  style_ref: 'style reference',
} as const satisfies Partial<Record<AssetKind, string>>;
type UploadKind = keyof typeof UPLOADS;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_UPLOAD_MIB = 25; // The direct-upload body limit leaves room for Base64 expansion.
const PROCESS_LABELS: Record<ShopProcessId, string> = {
  cnc_router: 'CNC router',
  laser_co2: 'CO₂ laser',
  laser_fiber: 'Fiber laser',
  channel_bender: 'Channel bender',
  welding: 'Welding',
  paint_shop: 'Paint / powder',
  general_fab: 'LED / assembly',
};
const NOT_CHECKED: Partial<Record<ShopProcessId, string>> = {
  cnc_router: 'internal corner radius',
  channel_bender: 'letter and return geometry, coil gauge and stroke clearance',
  welding: 'torch clearance and actual subframe',
  paint_shop: 'paint and assembly sequence',
};
const MACHINES: Record<ShopProcessId, keyof KbSnapshotDto['catalog']['machines']> = {
  cnc_router: 'cncRouter',
  laser_co2: 'laserCo2',
  laser_fiber: 'laserFiber',
  channel_bender: 'channelBender',
  welding: 'welding',
  paint_shop: 'paintShop',
  general_fab: 'generalFab',
};
const RULE_COVERAGE: Record<string, string> = {
  site_fit: 'site fit',
  geometry_and_attachment: 'geometry and attachment',
  seam_layout: 'seam layout',
  internal_corner_geometry: 'internal corner geometry',
  channel_bender_geometry: 'channel bender geometry',
  actual_weld_clearance: 'actual weld clearance',
  paint_assembly_sequence: 'paint and assembly sequence',
  actual_led_cavity_depth: 'actual LED cavity depth',
};
type DimensionSource = { kind: 'manual' } | { kind: 'photo_calibration'; calibratedAt: string };
// The integrated API records this on new concepts. Older saved rows do not contain it.
type RecordedReport = DfmReport & {
  provenance?: {
    kbVersion: number;
    dimensionsMm: DfmCheckInput['dimensionsMm'];
    dimensionSource: DimensionSource;
    usesPlaceholderSpecs: boolean;
    notChecked: string[];
  };
};

function isUploadKind(kind: AssetKind): kind is UploadKind {
  return Object.prototype.hasOwnProperty.call(UPLOADS, kind);
}

function accepts(kind: UploadKind, mimeType: string) {
  return kind === 'brand_pdf' ? mimeType === 'application/pdf' : IMAGE_TYPES.includes(mimeType);
}

function briefPages(asset: AssetDto) {
  const pdf = asset.metadata?.pdf;
  return pdf?.brief && pdf.selectedPages.length <= MAX_CONCEPT_PDF_PAGES ? pdf.selectedPages : [];
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function upsert<T extends { id: string }>(items: T[], fresh: T[]) {
  const updates = new Map(fresh.map((item) => [item.id, item]));
  const currentIds = new Set(items.map((item) => item.id));
  return [
    ...fresh.filter((item) => !currentIds.has(item.id)),
    ...items.map((item) => updates.get(item.id) ?? item),
  ];
}

function userError(error: unknown, fallback: string) {
  if (error instanceof ApiRequestError) {
    if (error.status === 403 || error.status === 404) {
      return 'This project or item is no longer available. Check access with your project administrator.';
    }
    if (error.status === 413) return 'This file is too large for direct upload.';
    if (error.code === 'invalid_dimension_source') {
      return 'The saved photo estimate has changed. Refresh references, then apply the estimate again or keep manual dimensions.';
    }
    if (error.code === 'invalid_reference_asset') {
      return 'An included reference is unavailable. Refresh references and review your selection.';
    }
  }
  return fallback;
}

function Message({
  text,
  action,
  onAction,
}: {
  text: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <div className="concepts-error">
      <span role="alert">{text}</span>{' '}
      {onAction && (
        <button className="btn ghost small-btn" onClick={onAction}>
          {action ?? 'Retry'}
        </button>
      )}
    </div>
  );
}

function DfmFindings({
  report,
  version,
  archived = false,
}: {
  report: RecordedReport;
  version: number;
  archived?: boolean;
}) {
  const label = {
    pass: 'Checks passed for supplied inputs',
    pass_with_warnings: 'Warnings for supplied inputs',
    fail: 'Checks found issues',
  }[report.status];
  const trace = report.provenance;
  return (
    <div className="dfm-box">
      <strong>{label}</strong>
      <span className="muted small">
        Shop knowledge base · KB v{trace?.kbVersion ?? version} · Advisory
      </span>
      {trace && (
        <div className="muted small">
          <div>
            {trace.dimensionsMm.width} × {trace.dimensionsMm.height} × {trace.dimensionsMm.depth} mm
            ·{' '}
            {trace.dimensionSource.kind === 'manual'
              ? 'manual dimensions'
              : 'photo-estimated width and height; manual depth'}
          </div>
          {trace.usesPlaceholderSpecs && <div>Includes placeholder shop specs.</div>}
          {!!trace.notChecked.length && (
            <div>
              Not checked:{' '}
              {trace.notChecked
                .map((id) => RULE_COVERAGE[id] ?? id.replaceAll('_', ' '))
                .join(', ')}
              .
            </div>
          )}
        </div>
      )}
      {!trace && archived && (
        <p className="small muted">
          This older output doesn’t record its dimension source or which checks were skipped.
        </p>
      )}
      {report.violations.length > 0 && (
        <ul className="dfm-list">
          {report.violations.map((v, index) => (
            <li key={`${v.code}-${index}`}>
              <strong>
                {v.severity === 'error' ? 'Issue' : 'Warning'} · {PROCESS_LABELS[v.process]} ·{' '}
                {v.title ?? v.code}
              </strong>
              <div>{v.message}</div>
              <div className="muted">
                {v.code} · {v.placeholderSpec ? 'Placeholder shop spec' : 'KB rule'}
              </div>
              {v.actualValue && v.limitValue && (
                <div>
                  Input: {v.actualValue} · Limit: {v.limitValue}
                </div>
              )}
              {v.suggestedFix && <div>{v.suggestedFix}</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface ConceptWorkspaceProps {
  projectId: string;
  project: ProjectDto;
}

/** Project chrome and navigation belong to the caller. The key isolates all transient requests/drafts. */
export function ConceptWorkspace(props: ConceptWorkspaceProps) {
  const userId = useAuth((state) => state.user?.id);
  if (!userId) return null;
  const scope = JSON.stringify([API_URL, userId, props.project.orgId, props.projectId]);
  return <ProjectConcepts key={scope} {...props} selectionKey={`spc.references.v1:${scope}`} />;
}

function ProjectConcepts({
  projectId,
  project,
  selectionKey,
}: ConceptWorkspaceProps & { selectionKey: string }) {
  const authed = useAuth((state) => state.authed);
  const instanceId = useId();
  const [panel, setPanel] = useState<Panel>('concepts');
  const [kb, setKb] = useState<KbSnapshotDto | null>(null);
  const [kbError, setKbError] = useState('');
  const [kbAttempt, setKbAttempt] = useState(0);
  const [assets, setAssets] = useState<AssetDto[] | null>(null);
  const [assetError, setAssetError] = useState('');
  const [assetAttempt, setAssetAttempt] = useState(0);
  const [linksRevision, setLinksRevision] = useState(0);
  const [assetsLoading, setAssetsLoading] = useState(true);
  const [concepts, setConcepts] = useState<ConceptDto[] | null>(null);
  const [galleryError, setGalleryError] = useState('');
  const [galleryAttempt, setGalleryAttempt] = useState(0);
  const [galleryLoading, setGalleryLoading] = useState(true);
  const promptField = useRef<HTMLTextAreaElement>(null);
  const [unavailable, setUnavailable] = useState(false);

  const [siteId, setSiteId] = useState('');
  const [pdfId, setPdfId] = useState('');
  const [referenceBusy, setReferenceBusy] = useState<UploadKind | 'calibrate' | 'extract' | null>(
    null,
  );
  const [uploadFailure, setUploadFailure] = useState<{
    kind: UploadKind;
    text: string;
    file?: File;
  } | null>(null);
  const [referenceNotice, setReferenceNotice] = useState('');

  const [archetypeChoice, setArchetype] = useState('halo_channel_letter');
  const [environment, setEnvironment] = useState<'indoor' | 'outdoor'>('outdoor');
  const [materialChoice, setMaterial] = useState('ss-304');
  const [thicknessChoice, setThickness] = useState('1.5');
  const [screwDraft, setScrewDraft] = useState(() => draftScrews());
  const shopInputs = useRef<HTMLDetailsElement>(null);
  const [finishChoice, setFinish] = useState('brushed-metal');
  const [ledChoice, setLed] = useState('');
  const [dimensions, setDimensions] = useState({ width: '1800', height: '450', depth: '50' });
  const [adopted, setAdopted] = useState<{
    assetId: string;
    calibration: ScaleCalibrationResult;
  } | null>(null);
  const [processIds, setProcesses] = useState<ShopProcessId[]>([
    'laser_fiber',
    'channel_bender',
    'welding',
    'paint_shop',
    'general_fab',
  ]);
  const [allowSeamSplit, setSeamSplit] = useState(true);
  const [check, setCheck] = useState<{ stamp: string; version: number; report: DfmReport } | null>(
    null,
  );
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');

  const [prompt, setPrompt] = useState(
    'Architectural storefront halo-lit wordmark mounted centered above main entrance',
  );
  const [preferredProvider, setProvider] =
    useState<GenerateConceptRequest['preferredProvider']>('auto');
  const [aspectRatio, setAspect] = useState<GenerateConceptRequest['aspectRatio']>('16:9');
  const [generating, setGenerating] = useState<'compile' | 'generate' | null>(null);
  const [generationError, setGenerationError] = useState<{
    text: string;
    compileOnly: boolean;
    stamp: string;
  } | null>(null);
  const [outputStamps, setOutputStamps] = useState<Record<string, string>>({});
  const [brokenPreviews, setBrokenPreviews] = useState<Record<string, string>>({});

  useEffect(() => {
    let ignore = false;
    authed(kbApi.get)
      .then(({ kb }) => {
        if (!ignore) setKb(kb);
      })
      .catch((error: unknown) => {
        if (!ignore) setKbError(userError(error, 'Could not load the shop knowledge base.'));
      });
    return () => {
      ignore = true;
    };
  }, [authed, kbAttempt]);

  useEffect(() => {
    let ignore = false;
    authed((token) => assetsApi.list(token, projectId))
      .then(({ assets }) => {
        if (!ignore) {
          setAssets(
            assets.filter(
              (asset) => asset.projectId === projectId && asset.orgId === project.orgId,
            ),
          );
          setLinksRevision((n) => n + 1);
        }
      })
      .catch((error: unknown) => {
        if (ignore) return;
        if (error instanceof ApiRequestError && [403, 404].includes(error.status))
          setUnavailable(true);
        setAssetError(userError(error, 'Could not load project references.'));
      })
      .finally(() => {
        if (!ignore) setAssetsLoading(false);
      });
    return () => {
      ignore = true;
    };
  }, [authed, projectId, project.orgId, assetAttempt]);

  useEffect(() => {
    let ignore = false;
    authed((token) => conceptsApi.list(token, projectId))
      .then(({ concepts }) => {
        if (!ignore) {
          setConcepts(concepts.filter((concept) => concept.projectId === projectId));
          setBrokenPreviews({});
        }
      })
      .catch((error: unknown) => {
        if (ignore) return;
        if (error instanceof ApiRequestError && [403, 404].includes(error.status))
          setUnavailable(true);
        setGalleryError(userError(error, 'Could not load saved concepts.'));
      })
      .finally(() => {
        if (!ignore) setGalleryLoading(false);
      });
    return () => {
      ignore = true;
    };
  }, [authed, projectId, galleryAttempt]);

  const references = (assets ?? []).filter(
    (a) => isUploadKind(a.kind) && a.status === 'ready' && accepts(a.kind, a.mimeType),
  );
  const selection = useIncludedReferences(
    selectionKey,
    assets && references.filter((a) => a.kind !== 'brand_pdf' || briefPages(a).length > 0),
  );
  const photos = references.filter((a) => a.kind === 'site_photo');
  const pdfs = references.filter((a) => a.kind === 'brand_pdf');
  const [photoChoice] = selection.ids('site_photo');
  const [pdfChoice] = selection.ids('brand_pdf');
  const includedPhoto = photos.find((a) => a.id === photoChoice);
  const includedPdf = pdfs.find((a) => a.id === pdfChoice);
  // The preview may open the first available file. It never selects it for a prompt.
  const site = photos.find((a) => a.id === siteId) ?? includedPhoto ?? photos[0];
  const pdf = pdfs.find((a) => a.id === pdfId) ?? includedPdf ?? pdfs[0];
  const pdfPages = includedPdf ? briefPages(includedPdf) : [];
  const activeLogoIds = selection.ids('brand_logo');
  const activeStyleIds = selection.ids('style_ref');
  const referenceLocked = assetsLoading || !!assetError || referenceBusy !== null;

  const catalog = kb?.catalog;
  const archetype =
    catalog?.archetypes.find((a) => a.id === archetypeChoice) ?? catalog?.archetypes[0];
  const compatible =
    catalog && archetype ? filterCompatibleOptions(catalog, archetype.id, environment) : null;
  const material =
    compatible?.materials.find((m) => m.id === materialChoice) ?? compatible?.materials[0];
  const finishes =
    compatible?.finishes.filter(
      (f) => material && f.compatibleCategories.includes(material.category),
    ) ?? [];
  const finish = finishes.find((f) => f.id === finishChoice) ?? finishes[0];
  const led = compatible?.ledModules.find((l) => l.id === ledChoice);
  const thicknessMm = Number(thicknessChoice);
  const screws = readScrews(screwDraft);
  const gaugeValid = stockThicknessSchema.safeParse(thicknessMm).success;
  const input: DfmCheckInput = {
    archetypeId: archetype?.id ?? '',
    environment,
    dimensionsMm: {
      width: Number(dimensions.width),
      height: Number(dimensions.height),
      depth: Number(dimensions.depth),
    },
    materialId: material?.id ?? '',
    thicknessMm,
    screws: screws.data,
    finishId: finish?.id ?? '',
    ledModuleId: led?.id ?? null,
    processIds,
    allowSeamSplit,
  };
  const positiveDimensions = Object.values(input.dimensionsMm).every(
    (n) => Number.isFinite(n) && n > 0,
  );
  const validSpec =
    positiveDimensions &&
    !!archetype &&
    !!material &&
    !!finish &&
    processIds.length > 0 &&
    gaugeValid &&
    screws.success;
  const staleEstimate =
    !!adopted &&
    (includedPhoto?.id !== adopted.assetId ||
      includedPhoto.metadata?.calibration?.calibratedAt !== adopted.calibration.calibratedAt);
  const dimensionProvenance: DimensionSource = adopted
    ? { kind: 'photo_calibration', calibratedAt: adopted.calibration.calibratedAt }
    : { kind: 'manual' };
  const request = {
    ...input,
    dimensionSource: dimensionProvenance,
    prompt: prompt.trim(),
    preferredProvider,
    aspectRatio,
    sitePhotoAssetId: includedPhoto?.id,
    brandPdfAssetId: includedPdf?.id,
    selectedPdfPages: pdfPages,
    brandLogoAssetIds: activeLogoIds,
    styleRefAssetIds: activeStyleIds,
  };
  const dimensionSource = adopted
    ? `Photo estimate · width and height from ${adopted.calibration.referenceLabel} · depth entered manually`
    : 'Manual design dimensions · not survey measurements';
  const checkStamp = JSON.stringify([
    input,
    screws.success ? null : screwDraft,
    adopted?.assetId,
    adopted?.calibration.calibratedAt,
    kb?.version,
  ]);
  const outputStamp = JSON.stringify([
    request,
    checkStamp,
    includedPhoto?.metadata?.calibration?.calibratedAt,
    includedPdf?.metadata?.pdf?.ingestedAt,
  ]);
  const currentCheck = check?.stamp === checkStamp && check.version === kb?.version ? check : null;
  const canGenerate =
    validSpec &&
    !staleEstimate &&
    request.prompt.length >= 3 &&
    !generating &&
    !galleryLoading &&
    !referenceLocked &&
    assets !== null;
  const skipped = processIds.flatMap((id) => NOT_CHECKED[id] ?? []);
  if (led) skipped.push('actual LED cavity depth and layout');
  if (allowSeamSplit) skipped.push('seam placement and joinery');
  const hasPlaceholder =
    material?.placeholderSpec ||
    finish?.placeholderSpec ||
    led?.placeholderSpec ||
    (catalog && processIds.some((id) => catalog.machines[MACHINES[id]].placeholderSpec));

  function editShopInputs(saved?: DfmCheckInput) {
    if (saved) {
      setArchetype(saved.archetypeId);
      setEnvironment(saved.environment);
      setMaterial(saved.materialId);
      setFinish(saved.finishId);
      setThickness(String(saved.thicknessMm));
      setScrewDraft(draftScrews(saved.screws));
      setLed(saved.ledModuleId ?? '');
      setProcesses(saved.processIds);
      setSeamSplit(!!saved.allowSeamSplit);
      setCheck(null);
      setCheckError('');
    }
    const section = shopInputs.current;
    if (section) {
      section.open = true;
      section.querySelector('select')?.focus();
    }
  }

  function refreshAssets() {
    setAssetError('');
    setAssetsLoading(true);
    setAssetAttempt((n) => n + 1);
  }

  function refreshGallery() {
    if (generating) return;
    setGalleryError('');
    setGalleryLoading(true);
    setGalleryAttempt((n) => n + 1);
  }

  async function upload(kind: UploadKind, file: File) {
    if (referenceLocked) return;
    setUploadFailure(null);
    setReferenceNotice('');
    if (!accepts(kind, file.type)) {
      setUploadFailure({
        kind,
        text:
          kind === 'brand_pdf'
            ? 'Choose a PDF (.pdf) for the brand book.'
            : 'Choose a PNG, JPEG or WebP image.',
      });
      return;
    }
    if (!file.size || file.size > MAX_UPLOAD_MIB * 1024 * 1024) {
      setUploadFailure({
        kind,
        text: `Choose a non-empty file no larger than ${MAX_UPLOAD_MIB} MiB.`,
      });
      return;
    }
    setReferenceBusy(kind);
    try {
      const dataBase64 = await fileToBase64(file);
      const { asset } = await authed((token) =>
        assetsApi.uploadDirect(token, projectId, {
          kind,
          filename: file.name,
          mimeType: file.type,
          dataBase64,
        }),
      );
      if (
        asset.projectId !== projectId ||
        asset.orgId !== project.orgId ||
        asset.kind !== kind ||
        asset.status !== 'ready'
      ) {
        throw new Error('Reference was not marked ready');
      }
      setAssets((prev) => upsert(prev ?? [], [asset]));
      setReferenceNotice(`${asset.filename} uploaded.`);
      if (kind === 'site_photo') setSiteId(asset.id);
      if (kind === 'brand_pdf') setPdfId(asset.id);
    } catch (error) {
      setUploadFailure({
        kind,
        text: userError(
          error,
          'Could not upload this file. Check that it opens normally, then retry or choose another file.',
        ),
        file,
      });
    } finally {
      setReferenceBusy(null);
    }
  }

  async function calibrate(assetId: string, value: ScaleCalibrationInput) {
    setReferenceBusy('calibrate');
    try {
      const res = await authed((token) => assetsApi.calibrate(token, projectId, assetId, value));
      const fresh = [res.asset, res.artifacts.svgAsset, res.artifacts.dxfAsset].filter(
        (a): a is AssetDto => !!a && a.projectId === projectId && a.orgId === project.orgId,
      );
      setAssets((prev) => upsert(prev ?? [], fresh));
    } finally {
      setReferenceBusy(null);
    }
  }

  async function extractPdf(assetId: string, pages: number[], synthesizeBrief: boolean) {
    setReferenceBusy('extract');
    try {
      const { asset, pdf } = await authed((token) =>
        assetsApi.ingestPdf(token, projectId, assetId, {
          selectedPages: pages,
          synthesizeBrief,
        }),
      );
      if (
        asset.projectId !== projectId ||
        asset.orgId !== project.orgId ||
        asset.id !== assetId ||
        asset.kind !== 'brand_pdf'
      )
        throw new Error('Invalid project reference');
      setAssets((prev) => upsert(prev ?? [], [{ ...asset, metadata: { ...asset.metadata, pdf } }]));
      return pdf.selectedPages;
    } finally {
      setReferenceBusy(null);
    }
  }

  async function validate() {
    if (!validSpec || checking) return;
    setChecking(true);
    setCheck(null);
    setCheckError('');
    try {
      const { report, kbVersion } = await authed((token) =>
        dfmApi.validate(token, projectId, input),
      );
      setCheck({ stamp: checkStamp, version: kbVersion, report });
    } catch (error) {
      setCheckError(userError(error, 'Could not check these inputs.'));
    } finally {
      setChecking(false);
    }
  }

  async function generate(compileOnly: boolean) {
    if (!canGenerate) return;
    setGenerating(compileOnly ? 'compile' : 'generate');
    setGenerationError(null);
    function saveResult(concept: ConceptDto) {
      if (concept.projectId !== projectId) return;
      setConcepts((prev) => upsert(prev ?? [], [concept]));
      setOutputStamps((prev) => ({ ...prev, [concept.id]: outputStamp }));
    }
    try {
      const { concept } = await authed((token) =>
        conceptsApi.generate(token, projectId, {
          ...request,
          compileOnly,
        }),
      );
      saveResult(concept);
    } catch (error) {
      const missingProvider =
        error instanceof ApiRequestError && error.code === 'model_not_configured';
      if (error instanceof ApiRequestError && error.code === 'invalid_reference_asset') {
        refreshAssets();
      }
      if (error instanceof ApiRequestError && error.concept) saveResult(error.concept);
      setGenerationError({
        compileOnly,
        stamp: outputStamp,
        text: missingProvider
          ? 'No image provider is configured. Ask your administrator about image generation, or compile the prompt without an image.'
          : userError(
              error,
              compileOnly
                ? 'Could not compile this prompt.'
                : 'Could not generate an image. Retry when you’re ready.',
            ),
      });
    } finally {
      setGenerating(null);
    }
  }

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = {
      ArrowLeft: (index + PANELS.length - 1) % PANELS.length,
      ArrowRight: (index + 1) % PANELS.length,
      Home: 0,
      End: PANELS.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const key = PANELS[next]![0];
    setPanel(key);
    document.getElementById(`${instanceId}-${key}-tab`)?.focus();
  }

  function openPanel(next: Panel) {
    setPanel(next);
    document.getElementById(`${instanceId}-${next}-tab`)?.focus();
  }

  function panelProps(key: Panel) {
    return {
      role: 'tabpanel',
      id: `${instanceId}-${key}`,
      'aria-labelledby': `${instanceId}-${key}-tab`,
      hidden: panel !== key,
      className: 'concepts-panel',
    };
  }

  function includeControl(asset: AssetDto, label = 'Include') {
    if (!isUploadKind(asset.kind)) return null;
    if (asset.kind === 'brand_pdf' && !briefPages(asset).length) return null;
    const choice = selection.control(asset.id, asset.kind);
    return (
      <label className="chip-check">
        <input
          type="checkbox"
          checked={choice.checked}
          disabled={referenceLocked || choice.full}
          onChange={(event) => choice.setChecked(event.currentTarget.checked)}
        />{' '}
        {label} <span className="concepts-sr">{asset.filename}</span>
      </label>
    );
  }

  if (unavailable) {
    return (
      <section className="concepts-workspace" aria-label="Concepts">
        <Message
          text="This project is no longer available. Check access with your project administrator."
          onAction={() => {
            refreshAssets();
            refreshGallery();
            setUnavailable(false);
          }}
        />
      </section>
    );
  }

  return (
    <section className="concepts-workspace" aria-label={`Concepts for ${project.name}`}>
      <div className="concepts-layout">
        <div className="concepts-stage">
          <div className="concepts-tabs" role="tablist" aria-label="Concept work area">
            {PANELS.map(([key, label], index) => (
              <button
                type="button"
                key={key}
                role="tab"
                id={`${instanceId}-${key}-tab`}
                aria-controls={`${instanceId}-${key}`}
                aria-selected={panel === key}
                tabIndex={panel === key ? 0 : -1}
                onClick={() => setPanel(key)}
                onKeyDown={(e) => moveTab(e, index)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="concepts-scroll">
            <section {...panelProps('concepts')}>
              <div className="concepts-heading concepts-heading-with-action">
                <div>
                  <h2>Concept studies</h2>
                  <p className="small muted">Visual direction · concept images are not to scale.</p>
                </div>
                {!!concepts?.length && (
                  <button
                    className="btn ghost"
                    type="button"
                    onClick={() => promptField.current?.focus()}
                  >
                    Go to design prompt
                  </button>
                )}
              </div>
              {galleryLoading && (
                <p role="status" className="concepts-state">
                  Loading saved concepts…
                </p>
              )}
              {galleryError && <Message text={galleryError} onAction={refreshGallery} />}
              {generating && (
                <p role="status" className="concepts-state">
                  {generating === 'compile' ? 'Compiling prompt…' : 'Generating concept image…'}
                </p>
              )}
              {concepts?.length === 0 && !galleryLoading && !galleryError && (
                <div className="concepts-empty">
                  <h3>Start your first concept</h3>
                  <p>Add a site photo or brand book for context, or begin with a design prompt.</p>
                  <div className="concepts-actions">
                    <button
                      className="btn"
                      type="button"
                      onClick={() => promptField.current?.focus()}
                    >
                      Go to design prompt
                    </button>
                    <button
                      className="btn ghost"
                      type="button"
                      onClick={() => openPanel('references')}
                    >
                      Add references
                    </button>
                  </div>
                </div>
              )}
              <div className="concept-gallery">
                {concepts?.map((c) => (
                  <article key={c.id} className="concept-card">
                    <div className="row-wrap">
                      <strong>
                        {c.status === 'compiled_only'
                          ? 'Compiled prompt · no image generated'
                          : c.status === 'failed'
                            ? 'Image not generated'
                            : 'Concept · not to scale'}
                      </strong>
                      <span className="badge">
                        {c.kbVersion ? `KB v${c.kbVersion}` : 'KB version unavailable'}
                      </span>
                    </div>
                    <div className="small muted">
                      {outputStamps[c.id]
                        ? outputStamps[c.id] === outputStamp && c.kbVersion === kb?.version
                          ? 'Submitted draft'
                          : 'Earlier draft · inputs or KB have changed'
                        : 'Saved output · not checked against the current draft'}
                    </div>
                    {c.imageUrl && brokenPreviews[c.id] !== c.imageUrl && (
                      <img
                        src={c.imageUrl}
                        alt={`Concept illustration: ${c.prompt}`}
                        className="concept-img"
                        onError={() =>
                          setBrokenPreviews((prev) => ({ ...prev, [c.id]: c.imageUrl! }))
                        }
                      />
                    )}
                    {c.status === 'completed' &&
                      (!c.imageUrl || brokenPreviews[c.id] === c.imageUrl) && (
                        <Message
                          text="The image preview is unavailable or its link expired."
                          action="Refresh image links"
                          onAction={generating || galleryLoading ? undefined : refreshGallery}
                        />
                      )}
                    <div>{c.prompt}</div>
                    {c.referenceSummary?.shopSpec && (
                      <div className="spec-receipt">
                        <div>
                          <strong>Saved shop inputs</strong>
                          <p>
                            {c.referenceSummary.shopSpec.thicknessMm} mm ·{' '}
                            {c.referenceSummary.shopSpec.materialId.replaceAll('-', ' ')} ·{' '}
                            {c.referenceSummary.shopSpec.finishId.replaceAll('-', ' ')}
                          </p>
                          <p>
                            {formatScrews(
                              c.referenceSummary.shopSpec.screws ?? { mode: 'unspecified' },
                            )}
                          </p>
                        </div>
                        {kb && kb.version === c.kbVersion ? (
                          <button
                            type="button"
                            className="btn ghost"
                            disabled={!!generating || checking}
                            onClick={() => editShopInputs(c.referenceSummary.shopSpec)}
                          >
                            Reuse shop inputs
                          </button>
                        ) : (
                          <span className="small">
                            Original shop catalog unavailable. Review these inputs manually.
                          </span>
                        )}
                        <small>
                          Shop inputs only · current dimensions and references stay unchanged.
                        </small>
                      </div>
                    )}
                    <details
                      open={
                        (c.status === 'compiled_only' && !c.referenceSummary?.shopSpec) || undefined
                      }
                    >
                      <summary>Compiled prompt · {c.promptCompiler}</summary>
                      <p className="concepts-text">{c.compiledPrompt}</p>
                      {c.negativeConstraints && (
                        <p className="small muted">Constraints: {c.negativeConstraints}</p>
                      )}
                    </details>
                    {c.dfmReport && (
                      <details>
                        <summary>Saved advisory check · for this output only</summary>
                        <DfmFindings report={c.dfmReport} version={c.kbVersion} archived />
                      </details>
                    )}
                  </article>
                ))}
              </div>
            </section>

            <section {...panelProps('references')}>
              <div className="concepts-heading">
                <h2>Project references</h2>
                <p className="small muted">
                  Private to this project. PNG, JPEG, WebP or PDF, up to {MAX_UPLOAD_MIB} MiB each.
                </p>
                <p className="small muted">
                  Choose Include to use up to 4 logos, 4 styles, 1 site photo and 1 extracted PDF
                  brief. Choices are saved for you on this device.
                </p>
              </div>
              {assetsLoading && (
                <p role="status" className="concepts-state">
                  Loading project references…
                </p>
              )}
              {assetError && <Message text={assetError} onAction={refreshAssets} />}
              <div className="concepts-uploads">
                {(Object.keys(UPLOADS) as UploadKind[]).map((kind) => (
                  <div key={kind}>
                    <StudioFilePicker
                      label={`Upload ${UPLOADS[kind]}`}
                      kind={kind === 'brand_pdf' ? 'pdf' : 'image'}
                      disabled={referenceLocked}
                      accept={kind === 'brand_pdf' ? 'application/pdf,.pdf' : IMAGE_TYPES.join(',')}
                      onFile={(file) => upload(kind, file)}
                    />
                    {referenceBusy === kind && <p role="status">Uploading {UPLOADS[kind]}…</p>}
                    {uploadFailure?.kind === kind && (
                      <Message
                        text={uploadFailure.text}
                        onAction={
                          uploadFailure.file && !referenceLocked
                            ? () => void upload(kind, uploadFailure.file!)
                            : undefined
                        }
                      />
                    )}
                  </div>
                ))}
              </div>
              {referenceNotice && <p role="status">{referenceNotice}</p>}
              {assets?.length === 0 && !assetsLoading && !assetError && (
                <p className="concepts-state">
                  <strong>No reference files yet.</strong> A site photo or brand book is a good
                  starting point.
                </p>
              )}
              <ul className="concepts-asset-list">
                {assets
                  ?.filter(
                    (a) =>
                      isUploadKind(a.kind) ||
                      a.kind === 'true_scale_svg' ||
                      a.kind === 'true_scale_dxf',
                  )
                  .map((a) => {
                    const ready = references.some((ref) => ref.id === a.id);
                    const reviewDrawing =
                      a.kind === 'true_scale_svg' || a.kind === 'true_scale_dxf';
                    return (
                      <li key={a.id}>
                        <div>
                          <strong>{a.filename}</strong>
                          <div className="small muted">
                            {isUploadKind(a.kind)
                              ? UPLOADS[a.kind]
                              : 'Estimated review drawing · not for fabrication'}
                          </div>
                        </div>
                        {ready && a.kind === 'site_photo' && (
                          <button
                            className="btn ghost small-btn"
                            disabled={referenceLocked}
                            onClick={() => {
                              setSiteId(a.id);
                              openPanel('site');
                            }}
                          >
                            Open site scale
                          </button>
                        )}
                        {ready && a.kind === 'brand_pdf' && (
                          <button
                            className="btn ghost small-btn"
                            disabled={referenceLocked}
                            onClick={() => {
                              setPdfId(a.id);
                              openPanel('pdf');
                            }}
                          >
                            Open PDF pages
                          </button>
                        )}
                        {ready && includeControl(a)}
                        {reviewDrawing && a.signedUrl && (
                          <a
                            className="btn ghost small-btn"
                            href={a.signedUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Download {a.kind === 'true_scale_svg' ? 'SVG' : 'DXF'}
                          </a>
                        )}
                        {!ready && !reviewDrawing && (
                          <span className="small muted">
                            {a.status === 'ready'
                              ? 'Unsupported format'
                              : a.status.replaceAll('_', ' ')}
                          </span>
                        )}
                      </li>
                    );
                  })}
              </ul>
              {!!assets?.some((a) => a.signedUrl) && (
                <button
                  className="btn ghost small-btn"
                  disabled={referenceLocked}
                  onClick={refreshAssets}
                >
                  Refresh reference links
                </button>
              )}
            </section>

            <section {...panelProps('site')}>
              <div className="concepts-heading">
                <h2>Estimate site scale</h2>
              </div>
              {assetError && <Message text={assetError} onAction={refreshAssets} />}
              {assetsLoading && !site && <p role="status">Loading site photos…</p>}
              {site ? (
                <>
                  <label>
                    Site photo
                    <select
                      value={site.id}
                      disabled={referenceLocked}
                      onChange={(e) => setSiteId(e.target.value)}
                    >
                      {photos.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.filename}
                        </option>
                      ))}
                    </select>
                  </label>
                  {includeControl(site, 'Include this photo in the draft')}
                  <ScaleCalibrator
                    key={site.id}
                    asset={site}
                    linksRevision={linksRevision}
                    busy={referenceLocked}
                    saving={referenceBusy === 'calibrate'}
                    materialLabel={material?.name}
                    finishLabel={finish?.name}
                    ledLabel={led?.name}
                    depthMm={input.dimensionsMm.depth}
                    onCalibrate={(value) => calibrate(site.id, value)}
                    onRefresh={refreshAssets}
                    onUseEstimate={(calibration) => {
                      if (!calibration.targetArtifactMm) return;
                      selection.control(site.id, 'site_photo').setChecked(true);
                      setDimensions((prev) => ({
                        ...prev,
                        width: String(calibration.targetArtifactMm!.widthMm),
                        height: String(calibration.targetArtifactMm!.heightMm),
                      }));
                      setAdopted({ assetId: site.id, calibration });
                    }}
                  />
                </>
              ) : (
                !assetsLoading &&
                !assetError && (
                  <button className="btn ghost" onClick={() => openPanel('references')}>
                    Add a site photo
                  </button>
                )
              )}
            </section>

            <section {...panelProps('pdf')}>
              <div className="concepts-heading">
                <h2>Brand book</h2>
              </div>
              {assetError && <Message text={assetError} onAction={refreshAssets} />}
              {assetsLoading && !pdf && <p role="status">Loading brand books…</p>}
              {pdf ? (
                <>
                  <label>
                    Brand PDF
                    <select
                      value={pdf.id}
                      disabled={referenceLocked}
                      onChange={(e) => setPdfId(e.target.value)}
                    >
                      {pdfs.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.filename}
                        </option>
                      ))}
                    </select>
                  </label>
                  {includeControl(pdf, 'Include the saved brief in the draft')}
                  <PdfIngestPanel
                    key={pdf.id}
                    pdfAsset={pdf}
                    assets={assets ?? []}
                    busy={referenceLocked}
                    extracting={referenceBusy === 'extract'}
                    onIngest={(pages, synthesize) => extractPdf(pdf.id, pages, synthesize)}
                    onRefresh={refreshAssets}
                  />
                </>
              ) : (
                !assetsLoading &&
                !assetError && (
                  <button className="btn ghost" onClick={() => openPanel('references')}>
                    Add a brand PDF
                  </button>
                )
              )}
            </section>

            <section {...panelProps('mockup')}>
              <div className="concepts-heading">
                <h2>Dimensioned mockup</h2>
                <p className="muted small">
                  {dimensionSource}. Illustrative placement, not a site registration.
                </p>
              </div>
              {panel === 'mockup' &&
                (positiveDimensions ? (
                  <div className="viewport-box">
                    <ViewportBoundary>
                      <Suspense fallback={<p role="status">Opening 3D mockup…</p>}>
                        <Viewport
                          {...conceptViewportMode}
                          widthMm={input.dimensionsMm.width}
                          heightMm={input.dimensionsMm.height}
                          depthMm={input.dimensionsMm.depth}
                          wallWidthMm={adopted?.calibration.photoRealWidthMm}
                          wallHeightMm={adopted?.calibration.photoRealHeightMm}
                          materialColor={material?.shaderProfile.baseColor}
                          metallic={material?.shaderProfile.metalness}
                          roughness={material?.shaderProfile.roughness}
                          ledColorHex={led?.emissiveHex ?? null}
                        />
                      </Suspense>
                    </ViewportBoundary>
                  </div>
                ) : (
                  <p>Enter positive dimensions to see the mockup.</p>
                ))}
            </section>
          </div>
        </div>

        <aside className="concepts-inspector" aria-label="Concept inspector">
          <section className="form-stack">
            <h2>Concept draft</h2>
            <label>
              Design prompt
              <textarea
                ref={promptField}
                rows={3}
                value={prompt}
                maxLength={2000}
                onChange={(e) => setPrompt(e.target.value)}
              />
            </label>
            <details className="concepts-disclosure">
              <summary>
                Image settings{' '}
                <span>
                  {aspectRatio} ·{' '}
                  {preferredProvider === 'auto'
                    ? 'Auto provider'
                    : preferredProvider === 'gemini'
                      ? 'Gemini'
                      : 'OpenAI'}
                </span>
              </summary>
              <div className="two-col">
                <label>
                  Image provider
                  <select
                    value={preferredProvider}
                    onChange={(e) => setProvider(e.target.value as typeof preferredProvider)}
                  >
                    <option value="auto">Auto</option>
                    <option value="gemini">Gemini</option>
                    <option value="openai">OpenAI</option>
                  </select>
                </label>
                <label>
                  Aspect ratio
                  <select
                    value={aspectRatio}
                    onChange={(e) => setAspect(e.target.value as typeof aspectRatio)}
                  >
                    <option value="16:9">16:9</option>
                    <option value="4:3">4:3</option>
                    <option value="1:1">1:1</option>
                  </select>
                </label>
              </div>
            </details>
            <p className="muted small" role="status">
              {assetsLoading ? (
                'Checking project references…'
              ) : (
                <>
                  {includedPhoto?.filename ?? 'No site photo'} · {activeLogoIds.length} logo ·{' '}
                  {activeStyleIds.length} style ·{' '}
                  {includedPdf
                    ? `${includedPdf.filename} pages ${pdfPages.join(', ')}`
                    : 'No extracted PDF brief in use'}
                </>
              )}
            </p>
            {selection.warning && (
              <Message
                text={selection.warning}
                action="Review references"
                onAction={() => openPanel('references')}
              />
            )}
            <div className="concepts-actions">
              <button
                className="btn ghost"
                disabled={!canGenerate}
                onClick={() => {
                  setPanel('concepts');
                  void generate(true);
                }}
              >
                {generating === 'compile' ? 'Compiling…' : 'Compile Prompt'}
              </button>
              <button
                className="btn"
                disabled={!canGenerate}
                onClick={() => {
                  setPanel('concepts');
                  void generate(false);
                }}
              >
                {generating === 'generate' ? 'Generating…' : 'Generate Concept'}
              </button>
            </div>
            <p className="muted small">
              Compile Prompt prepares text only. Generated images are not to scale.
            </p>
            {generationError && (
              <Message
                text={
                  generationError.stamp === outputStamp
                    ? generationError.text
                    : `Earlier draft: ${generationError.text}`
                }
                action={generationError.stamp === outputStamp ? 'Retry' : 'Run current draft'}
                onAction={
                  canGenerate
                    ? () => {
                        setPanel('concepts');
                        void generate(generationError.compileOnly);
                      }
                    : undefined
                }
              />
            )}
            {request.prompt.length < 3 && (
              <p className="muted small">Enter at least three characters in the design prompt.</p>
            )}
            {assetError && (
              <Message
                text="Load project references before compiling or generating."
                onAction={refreshAssets}
              />
            )}
          </section>
          <section className="form-stack">
            <h2>Design dimensions</h2>
            <div className="three-col">
              {(Object.keys(dimensions) as (keyof typeof dimensions)[]).map((axis) => (
                <label key={axis}>
                  {axis[0]!.toUpperCase() + axis.slice(1)} (mm)
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={dimensions[axis]}
                    onChange={(e) => {
                      const value = e.currentTarget.value;
                      setDimensions((prev) => ({ ...prev, [axis]: value }));
                      if (axis !== 'depth') setAdopted(null);
                    }}
                  />
                </label>
              ))}
            </div>
            <p className="muted small">
              {positiveDimensions ? dimensionSource : 'Enter a positive width, height and depth.'}
            </p>
            {staleEstimate && (
              <Message
                text="The adopted photo estimate no longer matches the selected photo and saved calibration. Apply a current estimate or keep these values as manual dimensions."
                action="Keep manual dimensions"
                onAction={() => setAdopted(null)}
              />
            )}
          </section>
          <section className="form-stack">
            <h2>Stock &amp; screws</h2>
            {!kb &&
              (kbError ? (
                <Message
                  text={kbError}
                  onAction={() => {
                    setKbError('');
                    setKbAttempt((n) => n + 1);
                  }}
                />
              ) : (
                <p role="status">Loading shop knowledge base…</p>
              ))}
            {catalog && (
              <>
                <details className="concepts-disclosure spec-disclosure" ref={shopInputs}>
                  <summary>
                    Materials &amp; shop inputs
                    <span>
                      {material?.name ?? 'Choose material'} ·{' '}
                      {gaugeValid ? `${thicknessMm} mm` : 'Enter thickness'}
                    </span>
                    <span>
                      {screws.success ? formatScrews(screws.data) : 'Complete screw fields'}
                    </span>
                  </summary>
                  <div className="form-stack">
                    <div className="two-col">
                      <label>
                        Sign type
                        <select
                          value={archetype?.id ?? ''}
                          onChange={(e) => {
                            setArchetype(e.target.value);
                            setThickness('');
                          }}
                        >
                          {catalog.archetypes.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Environment
                        <select
                          value={environment}
                          onChange={(e) => {
                            setEnvironment(e.target.value as typeof environment);
                            setThickness('');
                          }}
                        >
                          <option value="outdoor">Outdoor</option>
                          <option value="indoor">Indoor</option>
                        </select>
                      </label>
                    </div>
                    <label>
                      Substrate material
                      <select
                        value={material?.id ?? ''}
                        onChange={(e) => {
                          setMaterial(e.target.value);
                          setThickness('');
                        }}
                      >
                        {!material && <option value="">No compatible material</option>}
                        {compatible?.materials.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <GaugeField
                      gauges={material?.thicknessesMm ?? []}
                      value={thicknessChoice}
                      onChange={setThickness}
                    />
                    <label>
                      Finish
                      <select value={finish?.id ?? ''} onChange={(e) => setFinish(e.target.value)}>
                        {!finish && <option value="">No compatible finish</option>}
                        {finishes.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <ScrewFields draft={screwDraft} onChange={setScrewDraft} />
                    <p className="small muted">
                      Concept intent only. Use CAD to set individual part specs. Presets are not
                      recommendations.
                    </p>
                    <label>
                      LED illumination
                      <select value={led?.id ?? ''} onChange={(e) => setLed(e.target.value)}>
                        <option value="">Non-illuminated</option>
                        {compatible?.ledModules.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <fieldset>
                      <legend>Shop processes</legend>
                      <div className="chip-grid">
                        {(Object.keys(PROCESS_LABELS) as ShopProcessId[]).map((id) => (
                          <label key={id} className="chip-check">
                            <input
                              type="checkbox"
                              checked={processIds.includes(id)}
                              onChange={() =>
                                setProcesses((prev) =>
                                  prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id],
                                )
                              }
                            />
                            {PROCESS_LABELS[id]}
                          </label>
                        ))}
                      </div>
                      {processIds.length === 0 && (
                        <p className="small muted">Select at least one shop process.</p>
                      )}
                    </fieldset>
                    <label className="chip-check">
                      <input
                        type="checkbox"
                        checked={allowSeamSplit}
                        onChange={(e) => setSeamSplit(e.target.checked)}
                      />{' '}
                      Consider seam splits (does not create a seam plan)
                    </label>
                  </div>
                </details>
                {!validSpec && (
                  <button type="button" className="btn ghost" onClick={() => editShopInputs()}>
                    Complete shop inputs
                  </button>
                )}
                <p className="muted small">
                  Compile or generate to save these inputs with this concept.
                </p>
                <h2>Shop review (DFM)</h2>
                <button
                  className="btn ghost"
                  disabled={!validSpec || checking}
                  onClick={() => void validate()}
                >
                  {checking ? 'Checking…' : 'Run advisory check'}
                </button>
                {checkError && (
                  <Message
                    text={checkError}
                    onAction={validSpec ? () => void validate() : undefined}
                  />
                )}
                <div role="status">
                  {checking ? (
                    <p>Checking submitted inputs…</p>
                  ) : currentCheck ? (
                    <DfmFindings report={currentCheck.report} version={currentCheck.version} />
                  ) : (
                    <p>
                      {check
                        ? 'Check is out of date. Rerun it for the current inputs and knowledge base.'
                        : 'Not checked for this draft.'}
                    </p>
                  )}
                </div>
                {check && check.version !== kb.version && (
                  <button
                    className="btn ghost small-btn"
                    onClick={() => {
                      setKb(null);
                      setKbAttempt((n) => n + 1);
                    }}
                  >
                    Refresh shop knowledge base
                  </button>
                )}
                {hasPlaceholder && (
                  <p className="muted small">
                    One or more selected rules use placeholder shop specs.
                  </p>
                )}
                <p className="muted small">
                  Not checked: site survey, installation and fabrication approval, screw fit and
                  retention
                  {skipped.length ? `, ${skipped.join(', ')}` : ''}.
                </p>
              </>
            )}
          </section>
        </aside>
      </div>
    </section>
  );
}
