import { DEFAULT_KB_CATALOG, type AssetDto, type ConceptDto, type DfmReport } from '@spc/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConceptWorkspace } from './ConceptWorkspace';
import { useAuth } from '../state/auth';

const photo = fixtureAsset('photo', 'site_photo', 'Front door.png');
const pdf = fixtureAsset('pdf', 'brand_pdf', 'Brand book.pdf');
const report: DfmReport = {
  status: 'pass',
  valid: true,
  violations: [],
  compiledConstraintsSummary: 'Scope',
};
const project = { id: 'p1', name: 'Atrium', orgId: 'o1', createdAt: '' };
const view = <ConceptWorkspace projectId={project.id} project={project} />;

function fixtureAsset(id: string, kind: AssetDto['kind'], filename: string): AssetDto {
  return {
    id,
    kind,
    filename,
    projectId: 'p1',
    orgId: 'o1',
    uploadedBy: 'u1',
    sizeBytes: 120,
    mimeType: kind === 'brand_pdf' ? 'application/pdf' : 'image/png',
    sha256: '',
    widthPx: 1000,
    heightPx: 800,
    status: 'ready',
    metadata: null,
    signedUrl: `/asset/${id}`,
    signedUrlExpiresAt: null,
    createdAt: '',
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function mockProject(
  assets: AssetDto[] = [],
  handle?: (url: string, body: Record<string, unknown>) => Response | Promise<Response> | undefined,
) {
  const fetchMock = vi.fn(async (url: string, options?: RequestInit) => {
    const body = JSON.parse(String(options?.body ?? '{}')) as Record<string, unknown>;
    const custom = handle?.(url, body);
    if (custom) return custom;
    if (url.endsWith('/projects')) return json({ projects: [{ id: 'p1', name: 'Atrium' }] });
    if (url.endsWith('/kb')) return json({ kb: { version: 3, catalog: DEFAULT_KB_CATALOG } });
    if (url.endsWith('/models/status')) return json({ providers: [] });
    if (url.endsWith('/assets')) return json({ assets });
    if (url.endsWith('/concepts')) return json({ concepts: [] });
    return json({}, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  useAuth.setState({
    status: 'signed-in',
    accessToken: 'test-token',
    user: {
      id: 'u1',
      name: 'Ada',
      email: 'ada@example.test',
      orgId: 'o1',
      role: 'designer',
      disabled: false,
      mustChangePassword: false,
      expiresAt: null,
      maxDevices: 2,
      createdAt: '',
      lastLoginAt: null,
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

it('provides a keyboard route from the empty gallery to the draft', async () => {
  const user = userEvent.setup();
  mockProject();
  render(view);
  const jump = await screen.findByRole('button', { name: 'Go to design prompt' });
  jump.focus();
  await user.keyboard('{Enter}');
  expect(screen.getByRole('textbox', { name: 'Design prompt' })).toHaveFocus();
  expect(
    screen.getByText('Image settings', { exact: false }).closest('details'),
  ).not.toHaveAttribute('open');
  expect(screen.getByRole('button', { name: 'Compile Prompt' })).toBeVisible();
});

it('keeps entered dimensions until a deliberate keyboard-created estimate is applied', async () => {
  const user = userEvent.setup();
  const fetchMock = mockProject([photo], (url, body) => {
    if (!url.endsWith('/calibrate')) return;
    const calibration = {
      ...body,
      targetArtifactMm: { widthMm: 400, heightMm: 400 },
      photoRealWidthMm: 1000,
      photoRealHeightMm: 800,
      calibratedAt: '2026-01-01T00:00:00.000Z',
    };
    return json({ asset: { ...photo, metadata: { calibration } }, calibration, artifacts: {} });
  });
  render(view);
  await user.click(screen.getByRole('tab', { name: /site scale/i }));
  await screen.findByRole('combobox', { name: 'Site photo' });
  const length = screen.getByRole('spinbutton', { name: /reference length/i });
  expect(length).toHaveValue(null);
  const save = screen.getByRole('button', { name: /save estimate/i });
  expect(save).toBeDisabled();
  await user.type(length, '500');
  await user.click(screen.getByRole('checkbox', { name: /same plane/i }));
  const image = screen.getByRole('button', { name: /position on site photo/i });
  image.focus();
  await user.keyboard('{ArrowLeft}{Enter}{ArrowRight}{ArrowRight}{Enter}');
  expect(save).toBeEnabled();
  await user.click(screen.getByRole('button', { name: /set sign region/i }));
  image.focus();
  await user.keyboard('{ArrowUp}{Enter}{ArrowRight}{ArrowDown}{Enter}');
  await user.click(save);
  const width = screen.getByRole('spinbutton', { name: /width.*mm/i });
  expect(width).toHaveValue(1800);
  await user.click(await screen.findByRole('button', { name: /use estimate/i }));
  expect(width).toHaveValue(400);
  const payload = fetchMock.mock.calls.find(([url]) => url.endsWith('/calibrate'))?.[1]?.body;
  expect(JSON.parse(String(payload))).toMatchObject({
    pointA: { x: 0.49, y: 0.5 },
    pointB: { x: 0.51, y: 0.5 },
  });
  await user.click(screen.getByRole('button', { name: 'Compile Prompt' }));
  const adopted = () =>
    fetchMock.mock.calls
      .filter(([url]) => url.endsWith('/generate'))
      .map(([, init]) => JSON.parse(String(init?.body)));
  await waitFor(() =>
    expect(adopted()[0]).toMatchObject({
      dimensionsMm: { width: 400, height: 400, depth: 50 },
      dimensionSource: { kind: 'photo_calibration', calibratedAt: '2026-01-01T00:00:00.000Z' },
    }),
  );
  await user.clear(width);
  await user.type(width, '375');
  await user.click(screen.getByRole('button', { name: 'Compile Prompt' }));
  await waitFor(() =>
    expect(adopted()[1]).toMatchObject({
      dimensionsMm: { width: 375, height: 400, depth: 50 },
      dimensionSource: { kind: 'manual' },
    }),
  );
});

it('retries a broken site photo even if the signer returns the same link', async () => {
  const user = userEvent.setup();
  mockProject([photo]);
  render(view);
  await user.click(screen.getByRole('tab', { name: /site scale/i }));
  const preview = await screen.findByRole('img', { name: /site reference/i });
  const length = screen.getByRole('spinbutton', { name: /reference length/i });
  await user.type(length, '500');
  fireEvent.error(preview);
  expect(screen.getByRole('alert')).toHaveTextContent('Site photo preview unavailable');
  await user.click(screen.getByRole('button', { name: 'Refresh photo link' }));
  expect(await screen.findByRole('img', { name: /site reference/i })).toHaveAttribute(
    'src',
    photo.signedUrl,
  );
  expect(length).toHaveValue(500);
});

it('rejects invalid PDFs at the chooser and keeps saved extraction separate from pending page selection', async () => {
  const user = userEvent.setup({ applyAccept: false });
  let attempts = 0;
  const fetchMock = mockProject([pdf], (url, body) => {
    if (!url.endsWith('/ingest-pdf')) return;
    attempts += 1;
    if (attempts === 2) return json({ error: { message: 'Internal Python traceback' } }, 502);
    const metadata = {
      pdf: {
        selectedPages: body.selectedPages,
        workerEngine: 'pypdfium2-5.15.2',
        pageCount: 6,
        pages:
          attempts === 1
            ? [
                {
                  pageNumber: 2,
                  extractedColorsHex: [],
                  tableExtraction: {
                    status: 'complete',
                    tables: [
                      {
                        rows: [
                          ['Sign type', 'Finish'],
                          ['Halo letters', 'Satin brass'],
                        ],
                      },
                    ],
                    truncated: true,
                  },
                },
              ]
            : [
                {
                  pageNumber: 4,
                  extractedColorsHex: [],
                  tableExtraction: { status: 'unavailable' },
                },
              ],
        brief: { summary: attempts === 1 ? 'Saved brief' : 'Updated brief' },
      },
    };
    return json({ asset: { ...pdf, metadata }, pdf: metadata.pdf });
  });
  render(view);
  const refs = screen.getByRole('tab', { name: 'References' });
  screen.getByRole('tab', { name: 'Concepts' }).focus();
  await user.keyboard('{ArrowRight}');
  expect(refs).toHaveFocus();
  const input = await screen.findByLabelText('Upload brand PDF');
  await waitFor(() => expect(input).toBeEnabled());
  await user.tab();
  expect(screen.getByLabelText('Upload site photo')).toHaveFocus();
  await user.tab();
  expect(input).toHaveFocus();
  await user.upload(input, new File(['hello'], 'notes.txt', { type: 'text/plain' }));
  expect(await screen.findByText(/choose a pdf/i)).toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  await user.click(screen.getByRole('tab', { name: 'Brand PDF' }));
  const pages = screen.getByRole('textbox', { name: /page numbers/i });
  await user.type(pages, '2,nonsense');
  await user.click(screen.getByRole('button', { name: 'Extract brief' }));
  expect(await screen.findByText(/enter comma-separated page numbers/i)).toBeInTheDocument();
  await user.clear(pages);
  await user.type(pages, '2');
  await user.click(screen.getByRole('button', { name: 'Extract brief' }));
  expect(await screen.findByText('Saved brief')).toBeInTheDocument();
  const table = screen.getByRole('table', { name: /page 2.*table 1/i });
  expect(within(table).getByRole('cell', { name: 'Satin brass' })).toBeVisible();
  expect(screen.getByText(/table excerpts were shortened on page 2/i)).toBeVisible();
  await user.click(screen.getByRole('checkbox', { name: /page 2/i }));
  expect(screen.getByText('Saved brief')).toBeInTheDocument();
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/ingest-pdf'))).toHaveLength(1);
  await user.type(pages, '4');
  await user.click(screen.getByRole('button', { name: 'Extract brief' }));
  expect(await screen.findByText(/could not extract these pages/i)).toBeVisible();
  expect(screen.getByText('Saved brief')).toBeVisible();
  expect(table).toBeVisible();
  expect(screen.queryByText(/python traceback/i)).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Retry extraction' }));
  expect(await screen.findByText('Updated brief')).toBeVisible();
  expect(screen.getByRole('heading', { name: /saved extraction.*4/i })).toBeVisible();
  expect(screen.getByText(/table extraction unavailable on page 4/i)).toBeVisible();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

it('bounds advisory findings and compiled prompts to the submitted draft', async () => {
  const user = userEvent.setup();
  let finishCompile: ((response: Response) => void) | undefined;
  const fetchMock = mockProject([], (url) => {
    if (url.endsWith('/dfm/validate')) return json({ kbVersion: 3, report });
    if (url.endsWith('/concepts/generate'))
      return new Promise((resolve) => {
        finishCompile = resolve;
      });
  });
  render(view);
  const inspector = await screen.findByRole('complementary', { name: /concept inspector/i });
  expect(within(inspector).getByText(/not checked for this draft/i)).toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: 'Run advisory check' }));
  expect(await screen.findByText(/checks passed for supplied inputs/i)).toBeInTheDocument();
  expect(within(inspector).getByText(/KB v3/i)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /compile prompt/i }));
  await waitFor(() => expect(finishCompile).toBeDefined());
  await user.type(screen.getByRole('spinbutton', { name: /width.*mm/i }), '1');
  expect(screen.getByText(/check is out of date/i)).toBeInTheDocument();
  await act(async () =>
    finishCompile?.(
      json({
        concept: {
          id: 'c1',
          projectId: 'p1',
          status: 'compiled_only',
          prompt: 'Old draft',
          compiledPrompt: 'Original compiled content',
          promptCompiler: 'deterministic-kb',
          imageUrl: null,
          kbVersion: 3,
          dfmReport: report,
        } satisfies Partial<ConceptDto>,
      }),
    ),
  );
  expect(await screen.findByText(/earlier draft/i)).toBeInTheDocument();
  expect(screen.getByText(/no image generated/i)).toBeInTheDocument();
  expect(
    JSON.parse(String(fetchMock.mock.calls.find(([url]) => url.endsWith('/generate'))?.[1]?.body)),
  ).toMatchObject({
    compileOnly: true,
    dimensionsMm: { width: 1800 },
    dimensionSource: { kind: 'manual' },
  });
});

it('does not expose late assets or DFM while a different project is active', async () => {
  const user = userEvent.setup();
  const finish: Record<string, (response: Response) => void> = {};
  mockProject([photo], (url) => {
    if (url.endsWith('dfm/validate') || url.endsWith('p2/assets')) {
      return new Promise((resolve) => {
        finish[url.split('/').slice(-2).join('/')] = resolve;
      });
    }
  });
  const { rerender } = render(view);
  await user.click(screen.getByRole('tab', { name: 'Site scale' }));
  expect(await screen.findByRole('option', { name: photo.filename })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Run advisory check' }));
  await waitFor(() => expect(finish['dfm/validate']).toBeDefined());

  rerender(<ConceptWorkspace projectId="p2" project={{ ...project, id: 'p2', name: 'Annex' }} />);
  await user.click(screen.getByRole('tab', { name: 'Site scale' }));
  expect(screen.getByRole('region', { name: 'Concepts for Annex' })).toBeVisible();
  expect(screen.queryByText(photo.filename)).not.toBeInTheDocument();
  expect(await screen.findByText('Loading site photos…')).toBeVisible();
  await act(async () => {
    finish['dfm/validate']?.(json({ kbVersion: 3, report }));
    finish['p2/assets']?.(json({ assets: [photo] })); // Defensive: mismatched response asset.
  });
  expect(await screen.findByRole('button', { name: 'Add a site photo' })).toBeVisible();
  expect(screen.getByText('Not checked for this draft.')).toBeVisible();
  expect(screen.queryByText('Checks passed for supplied inputs')).not.toBeInTheDocument();
});
