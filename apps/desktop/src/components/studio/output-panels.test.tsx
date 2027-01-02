import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CadExportDto, CadSessionDto, RenderJobDto } from '@spc/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RenderQueuePanel } from './RenderQueuePanel';
import { SheetExporterPanel } from './SheetExporterPanel';

const dxf = vi.hoisted(() => ({
  constructed: vi.fn(),
  load: vi.fn(),
  getLayers: vi.fn(),
  showLayer: vi.fn(),
  destroy: vi.fn(),
  forceContextLoss: vi.fn(),
  getRenderer: vi.fn(),
}));

vi.mock('dxf-viewer', () => ({
  DxfViewer: class {
    private canvas = document.createElement('canvas');

    constructor(host: HTMLElement) {
      dxf.constructed();
      host.appendChild(this.canvas);
    }

    GetCanvas = () => this.canvas;
    GetRenderer = dxf.getRenderer;
    Load = dxf.load;
    GetLayers = dxf.getLayers;
    ShowLayer = dxf.showLayer;
    Destroy = dxf.destroy;
  },
}));

const written = { canWrite: true, busy: false };
const session: CadSessionDto = {
  id: 'sess-1',
  revisionId: 'revision-2',
  projectId: 'p1',
  name: 'Lightbox',
  sourceFilename: 'lightbox.step',
  sourceSha256: '',
  ops: [],
  metadata: {
    units: 'mm',
    sourceUnits: 'mm',
    solidCount: 0,
    planarFaceCount: 0,
    bbox: { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] },
    parts: [],
    faceMaterialOverrides: {},
    uvDecals: [],
    dfmIssues: [],
    appliedOpsCount: 0,
    warnings: [],
  },
  glbUrl: '',
  stepUrl: '',
  sourceStepUrl: '',
  createdBy: '',
  createdAt: '',
  updatedAt: '',
};
const drawing: CadExportDto = {
  id: 'drawing-1',
  revisionId: session.revisionId,
  drawing: null,
  sessionId: session.id,
  projectId: session.projectId,
  format: 'svg',
  projection: 'third_angle',
  purpose: 'permit',
  sheetSize: 'A3',
  filename: 'lightbox.svg',
  downloadUrl: '/drawings/1',
  createdAt: '',
};
const queued: RenderJobDto = {
  id: 'job-1',
  revisionId: session.revisionId,
  sessionId: session.id,
  projectId: session.projectId,
  preset: 'hero_three_quarter',
  width: 960,
  height: 540,
  samples: 24,
  status: 'queued',
  progressPct: 0,
  stage: 'queued',
  cacheHit: false,
  error: null,
  imageUrl: null,
  createdAt: '',
  startedAt: null,
  finishedAt: null,
};
const revision = { id: 'revision-2', label: 'Saved revision 02' };
const ok = async () => {};

function sheetProps() {
  return {
    ...written,
    session,
    exportsList: [drawing],
    svgPreview: null,
    onGenerateSheet: vi.fn(ok),
    onPreviewSvg: vi.fn(ok),
    onDownloadBinary: vi.fn(ok),
  };
}

function renderProps() {
  return {
    ...written,
    renders: [queued],
    renderImages: {},
    onSubmitRender: vi.fn(ok),
    onCancelRender: vi.fn(ok),
    onLoadRenderImage: vi.fn(ok),
    onDownloadBinary: vi.fn(ok),
  };
}

it('distinguishes paper-fit drafts and full-size DXF before export', async () => {
  const props = sheetProps();
  const user = userEvent.setup();
  render(<SheetExporterPanel {...props} revision={revision} />);
  expect(screen.getByText(revision.label)).toBeInTheDocument();
  expect(screen.getByText('Fit to paper')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Generate 2D Sheet' }));
  expect(props.onGenerateSheet).toHaveBeenLastCalledWith(
    expect.objectContaining({ purpose: 'permit', title: 'Review drawing — Lightbox' }),
  );
  await user.click(screen.getByRole('radio', { name: 'Fabrication handoff' }));
  await user.selectOptions(screen.getByLabelText('Format'), 'dxf');
  expect(screen.queryByLabelText('Paper size')).not.toBeInTheDocument();
  expect(screen.getAllByText('1:1 model space').length).toBeGreaterThan(0);
  expect(screen.getByText(/not CNC toolpaths/i)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Generate 2D Sheet' }));
  expect(props.onGenerateSheet).toHaveBeenLastCalledWith(
    expect.objectContaining({ purpose: 'fabrication', format: 'dxf' }),
  );
  await user.click(screen.getByRole('radio', { name: 'Permit draft' }));
  await user.selectOptions(screen.getByLabelText('Format'), 'pdf');
  expect(screen.getByLabelText('Format')).toHaveValue('pdf');
  expect(screen.getByText('Fit to paper')).toBeInTheDocument();
  expect(screen.getByText(/not a permit submittal/i)).toBeInTheDocument();
});

it('shows a local drawing error and retries without losing the setup', async () => {
  const props = sheetProps();
  props.onGenerateSheet.mockRejectedValueOnce(new Error('worker internals'));
  const user = userEvent.setup();
  render(<SheetExporterPanel {...props} />);
  await user.selectOptions(screen.getByLabelText('Paper size'), 'A1');
  await user.click(screen.getByRole('button', { name: 'Generate 2D Sheet' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not export the drawing');
  expect(screen.queryByText('worker internals')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Retry export' }));
  expect(props.onGenerateSheet).toHaveBeenLastCalledWith(
    expect.objectContaining({ sheetSize: 'A1' }),
  );
  expect(await screen.findByText('Drawing exported.')).toBeInTheDocument();
});

it('previews drawing SVG as an image and supports retrying a failed download', async () => {
  const props = sheetProps();
  props.onDownloadBinary.mockRejectedValueOnce(new Error('link expired'));
  const user = userEvent.setup();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script></script></svg>';
  render(<SheetExporterPanel {...props} svgPreview={svg} />);
  const image = screen.getByRole('img', { name: 'SVG drawing preview' });
  expect(image.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
  expect(document.querySelector('svg script')).toBeNull();
  await user.click(screen.getByRole('button', { name: /download lightbox.svg/i }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not download');
  await user.click(screen.getByRole('button', { name: /retry download for lightbox.svg/i }));
  expect(props.onDownloadBinary).toHaveBeenLastCalledWith('/drawings/1', 'lightbox.svg');
  expect(await screen.findByText('Download requested.')).toBeInTheDocument();
});

it('does not report success or failure for a cancelled native Save As', async () => {
  const props = sheetProps();
  const onDownloadBinary = vi.fn(async () => false);
  render(<SheetExporterPanel {...props} onDownloadBinary={onDownloadBinary} />);
  const download = screen.getByRole('button', { name: /download lightbox.svg/i });
  await userEvent.click(download);
  await waitFor(() => expect(download).toBeEnabled());
  expect(onDownloadBinary).toHaveBeenCalledOnce();
  expect(screen.queryByText('Download requested.')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the last known queue visible when polling fails and allows reconnecting', async () => {
  const onRetryPoll = vi.fn(ok);
  const props = renderProps();
  render(
    <RenderQueuePanel
      {...props}
      pollError="Network unavailable"
      onRetryPoll={onRetryPoll}
      revision={revision}
    />,
  );
  expect(screen.getByText(revision.label)).toBeInTheDocument();
  expect(screen.getByText(/CAD viewport is an in-app preview/)).toBeInTheDocument();
  expect(screen.getByText('Queued')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Network unavailable');
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Retry status' }));
  expect(onRetryPoll).toHaveBeenCalledOnce();
});

it('distinguishes loading or failed output history from an empty revision', async () => {
  const retryDrawings = vi.fn();
  const retryRenders = vi.fn(ok);
  const drawings = { ...sheetProps(), exportsList: [], onRetryList: retryDrawings };
  const renders = { ...renderProps(), renders: [], onRetryPoll: retryRenders };
  const view = render(
    <>
      <SheetExporterPanel {...drawings} listLoading />
      <RenderQueuePanel {...renders} listLoading />
    </>,
  );
  expect(screen.getByText('Loading drawings for this revision…')).toBeVisible();
  expect(screen.getByText('Checking render queue…')).toBeVisible();
  expect(screen.queryByText('No drawings exported yet.')).not.toBeInTheDocument();
  expect(screen.queryByText('No Cycles renders queued yet.')).not.toBeInTheDocument();
  view.rerender(
    <>
      <SheetExporterPanel {...drawings} listError="Drawing history unavailable" />
      <RenderQueuePanel {...renders} pollError="Queue unavailable" />
    </>,
  );
  expect(screen.queryByText('No drawings exported yet.')).not.toBeInTheDocument();
  expect(screen.queryByText('No Cycles renders queued yet.')).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Retry drawings' }));
  await userEvent.click(screen.getByRole('button', { name: 'Retry status' }));
  expect(retryDrawings).toHaveBeenCalledOnce();
  expect(retryRenders).toHaveBeenCalledOnce();
  view.rerender(
    <>
      <SheetExporterPanel {...drawings} />
      <RenderQueuePanel {...renders} />
    </>,
  );
  expect(screen.getByText('No drawings exported yet.')).toBeVisible();
  expect(screen.getByText('No Cycles renders queued yet.')).toBeVisible();
});

it('keeps cancellation recoverable and waits for the real worker status', async () => {
  const props = renderProps();
  let finishCancel!: () => void;
  props.onCancelRender.mockRejectedValueOnce(new Error('temporarily unavailable'));
  props.onCancelRender.mockImplementationOnce(
    () => new Promise<void>((resolve) => (finishCancel = resolve)),
  );
  const user = userEvent.setup();
  render(<RenderQueuePanel {...props} />);
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm cancellation');
  await user.click(screen.getByRole('button', { name: 'Retry cancel' }));
  expect(screen.getByText('Requesting cancellation…')).toBeInTheDocument();
  finishCancel();
  expect(await screen.findByText('Cancellation requested.')).toBeInTheDocument();
  expect(screen.getByText('Queued')).toBeInTheDocument();
});

it('can reload a render after a PNG fails to decode, while keeping download available', async () => {
  const props = renderProps();
  const job = { ...queued, status: 'completed' as const, imageUrl: '/renders/1', progressPct: 100 };
  render(
    <RenderQueuePanel {...props} renders={[job]} renderImages={{ [job.id]: 'blob:invalid' }} />,
  );
  fireEvent.error(screen.getByRole('img'));
  expect(screen.getByRole('alert')).toHaveTextContent('The preview could not be displayed');
  const row = screen.getByRole('listitem');
  expect(within(row).getByRole('button', { name: 'Download PNG' })).toBeEnabled();
  await userEvent.click(within(row).getByRole('button', { name: 'Retry preview' }));
  expect(props.onLoadRenderImage).toHaveBeenCalledWith(job);
});

it('offers keyboard preview recovery to viewers without exposing export actions', async () => {
  const props = sheetProps();
  props.onPreviewSvg.mockRejectedValueOnce(new Error('unavailable'));
  const user = userEvent.setup();
  render(<SheetExporterPanel {...props} canWrite={false} />);
  expect(screen.queryByRole('button', { name: 'Generate 2D Sheet' })).not.toBeInTheDocument();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Preview lightbox.svg' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the drawing preview');
  await user.keyboard('{Enter}');
  expect(props.onPreviewSvg).toHaveBeenCalledTimes(2);
});

describe('shop DXF preview', () => {
  const shop = { ...drawing, id: 'shop-1', filename: 'shop.dxf', format: 'dxf' } as const;
  const other = { ...shop, id: 'shop-2', filename: 'other.dxf' };
  const bytes = new Uint8Array([0x44, 0x58, 0x46]).buffer;

  function prepareViewer() {
    vi.resetAllMocks();
    dxf.getRenderer.mockReturnValue({ forceContextLoss: dxf.forceContextLoss });
    dxf.getLayers.mockReturnValue([
      { name: 'OUTLINE', displayName: 'OUTLINE', visible: true },
      { name: 'HIDDEN', displayName: 'HIDDEN', visible: false },
    ]);
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = vi.fn(() => 'blob:shop-preview');
        static override revokeObjectURL = vi.fn();
      },
    );
    return vi.fn(async (_row: CadExportDto) => bytes);
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers the viewer only for DXF rows with an available byte loader', () => {
    const onLoadDxf = prepareViewer();
    const props = { ...sheetProps(), exportsList: [drawing, shop] };
    const view = render(<SheetExporterPanel {...props} />);
    expect(screen.queryByRole('button', { name: 'Preview DXF shop.dxf' })).toBeNull();
    view.rerender(<SheetExporterPanel {...props} onLoadDxf={onLoadDxf} />);
    expect(screen.getByRole('button', { name: 'Preview lightbox.svg' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Preview DXF shop.dxf' })).toBeEnabled();
    expect(onLoadDxf).not.toHaveBeenCalled();
    expect(dxf.constructed).not.toHaveBeenCalled();
  });

  it('opens and toggles exported layers with the keyboard, then releases the viewer', async () => {
    const onLoadDxf = prepareViewer();
    const user = userEvent.setup();
    const { unmount } = render(
      <SheetExporterPanel
        {...sheetProps()}
        canWrite={false}
        exportsList={[shop]}
        onLoadDxf={onLoadDxf}
      />,
    );
    await user.tab();
    const preview = screen.getByRole('button', { name: 'Preview DXF shop.dxf' });
    expect(preview).toHaveFocus();
    await user.keyboard('{Enter}');
    const outline = await screen.findByRole('checkbox', { name: 'OUTLINE' });
    expect(preview).toHaveAttribute('aria-expanded', 'true');
    expect(onLoadDxf).toHaveBeenCalledExactlyOnceWith(shop);
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(dxf.load).toHaveBeenCalledWith({
      url: 'blob:shop-preview',
      workerFactory: expect.any(Function),
    });
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:shop-preview');
    expect(screen.getByText(/not a CNC toolpath or production approval/i)).toBeVisible();
    expect(outline).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'HIDDEN' })).not.toBeChecked();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Download shop.dxf' })).toHaveFocus();
    await user.tab();
    expect(outline).toHaveFocus();
    await user.keyboard(' ');
    expect(outline).not.toBeChecked();
    expect(dxf.showLayer).toHaveBeenCalledExactlyOnceWith('OUTLINE', false);
    unmount();
    expect(dxf.destroy).toHaveBeenCalledOnce();
    expect(dxf.forceContextLoss).toHaveBeenCalledOnce();
  });

  it('recovers from private fetch and renderer errors without blocking the download', async () => {
    const onLoadDxf = prepareViewer().mockRejectedValueOnce(new Error('private download URL'));
    dxf.getRenderer.mockReturnValueOnce(null);
    const user = userEvent.setup();
    const props = { ...sheetProps(), exportsList: [shop] };
    const { unmount } = render(<SheetExporterPanel {...props} onLoadDxf={onLoadDxf} />);
    await user.click(screen.getByRole('button', { name: 'Preview DXF shop.dxf' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the DXF preview');
    expect(screen.queryByText('private download URL')).toBeNull();
    const retry = screen.getByRole('button', { name: 'Retry DXF preview' });
    await user.click(retry);
    expect(await screen.findByRole('alert')).toHaveTextContent('WebGL is unavailable');
    expect(screen.getByRole('heading', { name: 'Shop DXF preview' })).toHaveFocus();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Download shop.dxf' }));
    expect(props.onDownloadBinary).toHaveBeenCalledWith(shop.downloadUrl, shop.filename);
    await user.click(screen.getByRole('button', { name: 'Retry DXF preview' }));
    expect(await screen.findByRole('checkbox', { name: 'OUTLINE' })).toBeVisible();
    unmount();
  });

  it('releases the worker input and renderer on a parse error or graphics context loss', async () => {
    const onLoadDxf = prepareViewer();
    dxf.load.mockRejectedValueOnce(new Error('invalid private drawing'));
    const user = userEvent.setup();
    const { container } = render(
      <SheetExporterPanel {...sheetProps()} exportsList={[shop]} onLoadDxf={onLoadDxf} />,
    );
    await user.click(screen.getByRole('button', { name: 'Preview DXF shop.dxf' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the DXF preview');
    expect(screen.queryByText('invalid private drawing')).toBeNull();
    expect(dxf.destroy).toHaveBeenCalledOnce();
    expect(container.querySelector('canvas')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:shop-preview');
    await user.click(screen.getByRole('button', { name: 'Retry DXF preview' }));
    const preview = await screen.findByRole('img', { name: /DXF model-space drawing/ });
    const canvas = preview.querySelector('canvas');
    expect(canvas).not.toBeNull();
    fireEvent(canvas!, new Event('webglcontextlost'));
    expect(await screen.findByRole('alert')).toHaveTextContent('WebGL is unavailable');
    expect(dxf.destroy).toHaveBeenCalledTimes(2);
    expect(dxf.forceContextLoss).toHaveBeenCalledTimes(2);
    expect(container.querySelector('canvas')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('ignores a late response from replacement and cancels an active parse when closing', async () => {
    let finishFetch!: (value: ArrayBuffer) => void;
    const onLoadDxf = prepareViewer().mockImplementationOnce(
      () => new Promise((resolve) => (finishFetch = resolve)),
    );
    dxf.load.mockImplementation(() => new Promise(() => {}));
    const user = userEvent.setup();
    render(
      <SheetExporterPanel {...sheetProps()} exportsList={[shop, other]} onLoadDxf={onLoadDxf} />,
    );
    await user.click(screen.getByRole('button', { name: 'Preview DXF shop.dxf' }));
    expect(await screen.findByText('Loading DXF preview…')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Preview DXF other.dxf' }));
    await waitFor(() => expect(dxf.load).toHaveBeenCalledOnce());
    await act(async () => finishFetch(bytes));
    expect(dxf.constructed).toHaveBeenCalledOnce();
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Close DXF preview other.dxf' }));
    expect(screen.queryByText('Loading DXF preview…')).toBeNull();
    expect(dxf.destroy).toHaveBeenCalledOnce();
    expect(dxf.forceContextLoss).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:shop-preview');
  });
});

it('shows worker progress only while samples are rendering and can retry a failed render', async () => {
  const props = renderProps();
  const running = { ...queued, status: 'running' as const, stage: 'saving', progressPct: 96 };
  const view = render(<RenderQueuePanel {...props} renders={[running]} />);
  expect(screen.getByText('Saving PNG')).toBeInTheDocument();
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  view.rerender(
    <RenderQueuePanel {...props} renders={[{ ...running, stage: 'rendering', progressPct: 42 }]} />,
  );
  expect(screen.getByRole('progressbar')).toHaveValue(42);
  view.rerender(
    <RenderQueuePanel {...props} renders={[{ ...running, status: 'failed', stage: 'failed' }]} />,
  );
  expect(screen.getByText('Failed')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Retry render' }));
  expect(props.onSubmitRender).toHaveBeenCalledWith({
    preset: queued.preset,
    width: queued.width,
    height: queued.height,
    samples: queued.samples,
  });
});
