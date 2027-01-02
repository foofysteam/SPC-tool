import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CadSessionDto } from '@spc/shared';
import { CadStudio } from './CadStudio';

const listSessions = vi.hoisted(() => vi.fn());
const getSamples = vi.hoisted(() => vi.fn());
const getMaterials = vi.hoisted(() => vi.fn());
const fetchBinary = vi.hoisted(() => vi.fn());

vi.mock('../lib/api', () => ({
  ApiRequestError: class ApiRequestError extends Error {},
  cadApi: { listSessions, getSamples, getMaterials, fetchBinary },
}));
vi.mock('../state/auth', () => {
  const state = {
    user: { name: 'Designer', role: 'designer' },
    authed: (fn: (token: string) => unknown) => fn('token'),
  };
  return { useAuth: (select: (s: typeof state) => unknown) => select(state) };
});
vi.mock('../components/Viewport', () => ({ default: () => <div data-testid="viewport" /> }));

function session(id: string, name: string): CadSessionDto {
  return {
    id,
    projectId: 'p1',
    revisionId: `${id}-rev`,
    name,
    sourceFilename: `${id}.step`,
    sourceSha256: 'abc',
    ops: [],
    metadata: {
      sourceUnits: 'mm',
      units: 'mm',
      solidCount: 1,
      planarFaceCount: 1,
      bbox: { min: [0, 0, 0], max: [10, 2, 10], size: [10, 2, 10] },
      parts: [
        {
          partId: 'part_0',
          name: 'Plate',
          materialId: 'brushed_aluminum',
          volumeMm3: 1,
          surfaceAreaMm2: 1,
          bbox: { min: [0, 0, 0], max: [10, 2, 10], size: [10, 2, 10] },
          planarFaces: [],
        },
      ],
      faceMaterialOverrides: {},
      uvDecals: [],
      dfmIssues: [],
      appliedOpsCount: 0,
      warnings: [],
    },
    glbUrl: `/glb/${id}`,
    stepUrl: `/step/${id}`,
    sourceStepUrl: `/source/${id}`,
    createdBy: 'u1',
    createdAt: '',
    updatedAt: '',
  };
}

describe('CAD studio preferred session', () => {
  beforeEach(() => {
    listSessions.mockReset();
    getSamples.mockResolvedValue({ samples: [] });
    getMaterials.mockResolvedValue({ materials: [] });
    fetchBinary.mockResolvedValue(new ArrayBuffer(8));
    URL.createObjectURL = vi.fn(() => 'blob:model');
    URL.revokeObjectURL = vi.fn();
  });

  it('keeps a later model selection when Reload models runs', async () => {
    const user = userEvent.setup();
    listSessions.mockResolvedValue({
      sessions: [session('image-1', 'From image'), session('other-2', 'Earlier model')],
    });
    render(
      <CadStudio
        project={{ id: 'p1', name: 'Lobby', orgId: 'o1', createdAt: '' }}
        view="cad"
        preferredSessionId="image-1"
        onOpenCad={vi.fn()}
        onOpenOutputs={vi.fn()}
      />,
    );
    const picker = await screen.findByLabelText('Saved model');
    expect(picker).toHaveValue('image-1');
    await user.selectOptions(picker, 'other-2');
    expect(picker).toHaveValue('other-2');
    await user.click(screen.getByRole('button', { name: 'Reload models' }));
    await waitFor(() => expect(listSessions).toHaveBeenCalledTimes(2));
    expect(await screen.findByLabelText('Saved model')).toHaveValue('other-2');
  });
});
