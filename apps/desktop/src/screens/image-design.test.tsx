import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageDesignWorkspace } from './ImageDesignWorkspace';

const propose = vi.hoisted(() => vi.fn());
const build = vi.hoisted(() => vi.fn());
const getMaterials = vi.hoisted(() => vi.fn());

vi.mock('../lib/api', () => ({
  ApiRequestError: class ApiRequestError extends Error {},
  imageDesignApi: { propose, build },
  cadApi: { getMaterials },
}));
vi.mock('../state/auth', () => {
  const state = {
    user: { name: 'Designer', role: 'designer' },
    authed: (fn: (token: string) => unknown) => fn('token'),
  };
  return { useAuth: (select: (s: typeof state) => unknown) => select(state) };
});

const proposal = {
  assetId: '11111111-1111-4111-8111-111111111111',
  filename: 'flat.png',
  mimeType: 'image/png',
  widthPx: 600,
  heightPx: 220,
  analyzer: 'deterministic-local',
  liveAi: false,
  notice: 'A photo or generated image does not determine exact geometry.',
  inferred: {
    productType: 'flat_sign',
    productTypeReason: 'The image reads as a single face.',
    assumedWidthMm: 600,
    widthMm: 600,
    heightMm: 220,
    depthMm: 12,
    colorsHex: ['#c8ced6'],
    artworkText: null,
    suggestedMaterials: [
      { role: 'plate', materialId: 'brushed_aluminum', stock: 'Aluminum sheet', thicknessMm: 3 },
    ],
    suggestedHardware: 'Confirm screws.',
  },
};

describe('image design workspace', () => {
  beforeEach(() => {
    propose.mockReset();
    build.mockReset();
    getMaterials.mockResolvedValue({
      materials: [
        {
          id: 'brushed_aluminum',
          name: 'Brushed Aluminum',
          thicknessOptionsMm: [3],
        },
      ],
    });
    URL.createObjectURL = vi.fn(() => 'blob:preview');
    URL.revokeObjectURL = vi.fn();
    if (!File.prototype.arrayBuffer) {
      File.prototype.arrayBuffer = async function arrayBuffer() {
        return new Uint8Array([1, 2, 3]).buffer;
      };
    }
  });

  it('keeps inferred values distinct from confirmed manufacturing data', async () => {
    const user = userEvent.setup();
    propose.mockResolvedValue({ proposal });
    render(
      <ImageDesignWorkspace
        project={{ id: 'p1', name: 'Lobby', orgId: 'o1', createdAt: '' }}
        onOpenCad={vi.fn()}
        onOpenOutputs={vi.fn()}
      />,
    );
    const file = new File([new Uint8Array([1, 2, 3])], 'flat.png', { type: 'image/png' });
    await user.upload(screen.getByLabelText('Choose image'), file);
    expect(await screen.findByText(/Inferred size/)).toBeInTheDocument();
    expect(screen.getByText(/Not a measured size/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Build editable model' })).toBeDisabled();
    await user.click(screen.getByLabelText('No screws'));
    expect(screen.getByRole('button', { name: 'Build editable model' })).toBeDisabled();
    await user.click(
      screen.getByLabelText(
        /I confirm these manufacturing dimensions, materials, thickness and hardware/,
      ),
    );
    expect(screen.getByRole('button', { name: 'Build editable model' })).toBeEnabled();
  });
});
