import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CadExportDto, CadSessionDto, RenderJobDto } from '@spc/shared';
import { App } from '../App';
import { useAuth } from '../state/auth';

vi.mock('../components/Viewport', () => ({ default: () => <div data-testid="viewport" /> }));

const designerUser = {
  id: 'u1',
  email: 'des@spc.test',
  name: 'Ada',
  role: 'designer' as const,
  orgId: 'o1',
  disabled: false,
  mustChangePassword: false,
  expiresAt: null,
  maxDevices: 2,
  createdAt: '',
  lastLoginAt: null,
};

function makeSession(opsCount = 0): CadSessionDto {
  return {
    id: 'sess-1',
    projectId: 'p1',
    revisionId: `r${opsCount}`,
    name: 'Layered Lightbox',
    sourceFilename: 'layered_lightbox.step',
    sourceSha256: 'deadbeef',
    ops: opsCount === 0 ? [] : [{ id: 'op1', type: 'scale', mode: 'uniform', factor: 1.15 }],
    metadata: {
      sourceUnits: 'mm',
      units: 'mm',
      solidCount: 2,
      planarFaceCount: 12,
      bbox: { min: [0, 0, 0], max: [500, 80, 240], size: [500, 80, 240] },
      parts: [
        {
          partId: 'part_0',
          name: 'LightboxCabinet',
          materialId: 'powder_coat_black',
          volumeMm3: 10000,
          surfaceAreaMm2: 4000,
          bbox: { min: [0, 0, 0], max: [500, 80, 240], size: [500, 80, 240] },
          planarFaces: [
            {
              faceId: 'part_0_face_0',
              partId: 'part_0',
              normal: [0, -1, 0],
              origin: [250, 0, 120],
              uAxis: [1, 0, 0],
              vAxis: [0, 0, 1],
              bounds2d: { uMin: -250, uMax: 250, vMin: -120, vMax: 120 },
              areaMm2: 120000,
            },
          ],
        },
      ],
      faceMaterialOverrides: {},
      uvDecals: [],
      dfmIssues: [
        {
          severity: 'info',
          code: 'paint_before_acrylic_order',
          message: 'Powder coat cabinet before acrylic assembly.',
          partId: 'part_0',
        },
      ],
      appliedOpsCount: opsCount,
      warnings: [],
    },
    glbUrl: '/v1/projects/p1/cad/sessions/sess-1/glb',
    stepUrl: '/v1/projects/p1/cad/sessions/sess-1/step',
    sourceStepUrl: '/v1/projects/p1/cad/sessions/sess-1/source-step',
    createdBy: 'u1',
    createdAt: '',
    updatedAt: '',
  };
}

beforeEach(() => {
  localStorage.setItem('spc.dev-insecure.refresh-token', 'ref-1');
  useAuth.setState({ status: 'loading', user: null, accessToken: null, error: null });
  if (!URL.createObjectURL) {
    URL.createObjectURL = vi.fn(() => 'blob:mock-png');
  } else {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-png');
  }
  if (!URL.revokeObjectURL) URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('CAD Studio workflow in the project workspace', () => {
  it('loads sample STEP, replays ops, exports 2D SVG sheet, and runs Cycles render', async () => {
    let sessions: CadSessionDto[] = [];
    let exportsList: CadExportDto[] = [];
    let rendersList: RenderJobDto[] = [];

    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = input.split('?')[0]!;
      if (url.endsWith('/v1/auth/refresh')) {
        return new Response(
          JSON.stringify({
            accessToken: 'tok-1',
            refreshToken: 'ref-2',
            expiresIn: 900,
            user: designerUser,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/projects')) {
        return new Response(
          JSON.stringify({
            projects: [
              { id: 'p2', name: 'Exterior Sign', orgId: 'o1', createdAt: '' },
              { id: 'p1', name: 'Lobby Lightbox', orgId: 'o1', createdAt: '' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/cad/materials')) {
        return new Response(
          JSON.stringify({
            materials: [
              {
                id: 'satin_brass',
                name: 'Satin Brushed Brass',
                category: 'metal',
                baseColor: '#c8a258',
                metallic: 0.94,
                roughness: 0.26,
                transmission: 0,
                ior: 1.45,
                subsurface: 0,
                clearcoat: 0,
                anisotropic: 0.55,
                emissiveStrength: 0,
                thicknessOptionsMm: [1.5, 3],
                maxSheetMm: [1220, 2440],
                outdoorRated: true,
                notes: 'Outdoor rated',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/cad/samples')) {
        return new Response(
          JSON.stringify({
            samples: [{ id: 'layered_lightbox', name: 'Layered Lightbox', description: 'Sample' }],
          }),
          { status: 200 },
        );
      }
      if (
        url.endsWith('/v1/projects/p1/cad/sessions') &&
        (!init?.method || init.method === 'GET')
      ) {
        return new Response(JSON.stringify({ sessions }), { status: 200 });
      }
      if (url.endsWith('/v1/projects/p1/cad/sessions/sample')) {
        const s = makeSession(0);
        sessions = [s];
        return new Response(JSON.stringify({ session: s }), { status: 201 });
      }
      if (url.endsWith('/v1/projects/p1/cad/sessions/sess-1/ops')) {
        const s = makeSession(1);
        sessions = [s];
        return new Response(JSON.stringify({ session: s }), { status: 200 });
      }
      if (url.endsWith('/v1/projects/p1/cad/sessions/sess-1/glb')) {
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      }
      if (
        url.endsWith('/v1/projects/p1/cad/sessions/sess-1/sheets') &&
        (!init?.method || init.method === 'GET')
      ) {
        return new Response(JSON.stringify({ exports: exportsList }), { status: 200 });
      }
      if (url.endsWith('/v1/projects/p1/cad/sessions/sess-1/sheets') && init?.method === 'POST') {
        const exp: CadExportDto = {
          id: 'exp-1',
          revisionId: 'r1',
          drawing: null,
          sessionId: 'sess-1',
          projectId: 'p1',
          format: 'svg',
          filename: 'Layered_Lightbox-permit-A3.svg',
          projection: 'third_angle',
          sheetSize: 'A3',
          purpose: 'permit',
          downloadUrl: '/v1/projects/p1/cad/sessions/sess-1/sheets/exp-1',
          createdAt: '',
        };
        exportsList = [exp];
        return new Response(JSON.stringify({ export: exp, meta: {} }), { status: 201 });
      }
      if (url.endsWith('/v1/projects/p1/cad/sessions/sess-1/sheets/exp-1')) {
        return new Response(
          '<svg xmlns="http://www.w3.org/2000/svg"><text>TITLE BLOCK</text></svg>',
          {
            status: 200,
          },
        );
      }
      if (
        url.endsWith('/v1/projects/p1/cad/sessions/sess-1/renders') &&
        (!init?.method || init.method === 'GET')
      ) {
        return new Response(JSON.stringify({ renders: rendersList }), { status: 200 });
      }
      if (url.endsWith('/v1/projects/p1/cad/sessions/sess-1/renders') && init?.method === 'POST') {
        const r: RenderJobDto = {
          id: 'rj-1',
          revisionId: 'r1',
          sessionId: 'sess-1',
          projectId: 'p1',
          preset: 'hero_three_quarter',
          width: 960,
          height: 540,
          samples: 24,
          status: 'completed',
          progressPct: 100,
          stage: 'completed',
          cacheHit: true,
          error: null,
          imageUrl: '/v1/projects/p1/cad/sessions/sess-1/renders/rj-1/image',
          createdAt: '',
          startedAt: '',
          finishedAt: '',
        };
        rendersList = [r];
        return new Response(JSON.stringify({ render: r }), { status: 201 });
      }
      if (url.endsWith('/v1/projects/p1/cad/sessions/sess-1/renders/rj-1/image')) {
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    // Select the project and open CAD from the shared workspace.
    await userEvent.click(await screen.findByRole('button', { name: 'Open Lobby Lightbox' }));
    await userEvent.click(screen.getByRole('button', { name: 'CAD' }));
    expect(screen.getByRole('button', { name: 'CAD' })).toHaveAttribute('aria-current', 'page');

    // Load sample STEP
    await userEvent.click(await screen.findByRole('button', { name: 'Load sample' }));
    expect(await screen.findByText('LightboxCabinet')).toBeInTheDocument();
    expect(screen.getByText(/Powder coat cabinet before acrylic assembly/i)).toBeInTheDocument();

    // Add Scale Op
    await userEvent.click(screen.getByRole('button', { name: 'Add Scale' }));
    await waitFor(() =>
      expect(screen.getByText(/Replayable Ops Stack \(1\)/i)).toBeInTheDocument(),
    );

    // Switch to 2D Sheet tab & generate SVG sheet
    await userEvent.click(screen.getByRole('button', { name: 'Outputs' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Generate 2D Sheet' }));
    expect(await screen.findByRole('img', { name: /drawing/i })).toBeVisible();

    // Switch to Cycles Render tab & submit render
    await userEvent.click(screen.getByRole('button', { name: 'Renders' }));
    await userEvent.click(
      await screen.findByRole('button', { name: /queue.*render|render with cycles/i }),
    );
    expect(await screen.findByText('Cached')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: /preview png/i }));
    expect(await screen.findByRole('img', { name: 'Cycles render: Hero ¾ studio' })).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'Concepts' }));
    expect(screen.getByRole('heading', { name: 'Lobby Lightbox' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Concepts' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});
