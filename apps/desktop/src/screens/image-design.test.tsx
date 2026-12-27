import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageDesignWorkspace } from './ImageDesignWorkspace';

const propose = vi.hoisted(() => vi.fn());
const build = vi.hoisted(() => vi.fn());
const scratch = vi.hoisted(() => vi.fn());
const getMaterials = vi.hoisted(() => vi.fn());

vi.mock('../lib/api', () => ({
  ApiRequestError: class ApiRequestError extends Error {},
  imageDesignApi: { propose, build, scratch },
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
    artworkRegions: [{ x: 0.1, y: 0.4, width: 0.8, height: 0.08, colorHex: '#1f2933' }],
    signBoundsPx: { x: 20, y: 16, width: 560, height: 188 },
    faceBoundsPx: { x: 20, y: 16, width: 560, height: 188 },
    outline: 'rectangle',
    nestedFrame: false,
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
    scratch.mockReset();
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
    expect(screen.getByAltText('Uploaded design flat.png')).toHaveAttribute('src', 'blob:preview');
    expect(document.querySelector('.sc-image-preview-frame .sc-image-overlay')).toBeTruthy();
    expect(screen.getByText(/visible mark/)).toBeInTheDocument();
    expect(screen.getByText(/Not a measured size/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Build editable model' })).toBeDisabled();
    const confirm = screen
      .getByRole('heading', { name: 'Confirm manufacturing data' })
      .closest('section')!;
    await user.click(within(confirm).getByLabelText('No screws'));
    expect(screen.getByRole('button', { name: 'Build editable model' })).toBeDisabled();
    await user.click(
      within(confirm).getByLabelText(
        /I confirm these manufacturing dimensions, materials, thickness and hardware/,
      ),
    );
    expect(screen.getByRole('button', { name: 'Build editable model' })).toBeEnabled();
  });

  it('builds a from-scratch plate only after manufacturing confirmation', async () => {
    const user = userEvent.setup();
    scratch.mockResolvedValue({
      session: {
        id: 'sess-scratch',
        name: 'Desk coaster blank',
        metadata: { bbox: { size: [320, 6, 240] } },
      },
    });
    render(
      <ImageDesignWorkspace
        project={{ id: 'p1', name: 'Lobby', orgId: 'o1', createdAt: '' }}
        onOpenCad={vi.fn()}
        onOpenOutputs={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('heading', { name: 'Start a design from scratch' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Build from scratch' })).toBeDisabled();
    const scratchCard = screen
      .getByRole('heading', { name: 'Start a design from scratch' })
      .closest('section')!;
    await user.clear(within(scratchCard).getByLabelText('Scratch width (mm)'));
    await user.type(within(scratchCard).getByLabelText('Scratch width (mm)'), '320');
    await user.clear(within(scratchCard).getByLabelText('Scratch height (mm)'));
    await user.type(within(scratchCard).getByLabelText('Scratch height (mm)'), '240');
    await user.clear(within(scratchCard).getByLabelText('Scratch depth (mm)'));
    await user.type(within(scratchCard).getByLabelText('Scratch depth (mm)'), '6');
    await user.type(within(scratchCard).getByLabelText('Design name'), 'Desk coaster blank');
    await user.click(within(scratchCard).getByLabelText('No screws'));
    await user.click(
      within(scratchCard).getByLabelText(
        /I confirm these from-scratch dimensions, materials, thickness and hardware/,
      ),
    );
    expect(screen.getByRole('button', { name: 'Build from scratch' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Build from scratch' }));
    await waitFor(() =>
      expect(scratch).toHaveBeenCalledWith(
        'token',
        'p1',
        expect.objectContaining({
          startingSolid: 'blank_plate',
          name: 'Desk coaster blank',
          widthMm: 320,
          heightMm: 240,
          depthMm: 6,
          manufacturingConfirmed: true,
        }),
      ),
    );
    expect(
      await screen.findByText(/Desk coaster blank uses the confirmed envelope/),
    ).toBeInTheDocument();
  });

  it('rejects oversized files before reading bytes and clears a previous proposal on replacement failure', async () => {
    const user = userEvent.setup();
    propose.mockResolvedValueOnce({ proposal });
    render(
      <ImageDesignWorkspace
        project={{ id: 'p1', name: 'Lobby', orgId: 'o1', createdAt: '' }}
        onOpenCad={vi.fn()}
        onOpenOutputs={vi.fn()}
      />,
    );
    const first = new File([new Uint8Array([1, 2, 3])], 'flat.png', { type: 'image/png' });
    await user.upload(screen.getByLabelText('Choose image'), first);
    expect(await screen.findByText(/Inferred size/)).toBeInTheDocument();

    const oversized = new File([new Uint8Array([1])], 'huge.png', { type: 'image/png' });
    Object.defineProperty(oversized, 'size', { value: 26 * 1024 * 1024 });
    const read = vi.spyOn(oversized, 'arrayBuffer');
    await user.upload(screen.getByLabelText('Choose image'), oversized);
    expect(read).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/25 MiB/);

    propose.mockRejectedValueOnce(new Error('bad image'));
    const replacement = new File([new Uint8Array([4, 5, 6])], 'next.png', { type: 'image/png' });
    await user.upload(screen.getByLabelText('Choose image'), replacement);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText(/Inferred size/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Build editable model' })).not.toBeInTheDocument();
  });

  it('keeps the build button disabled for schema-invalid dimensions and uses a flat-sign depth default', async () => {
    const user = userEvent.setup();
    propose.mockResolvedValue({
      proposal: {
        ...proposal,
        inferred: { ...proposal.inferred, productType: 'dimensional_sign', depthMm: 65 },
      },
    });
    render(
      <ImageDesignWorkspace
        project={{ id: 'p1', name: 'Lobby', orgId: 'o1', createdAt: '' }}
        onOpenCad={vi.fn()}
        onOpenOutputs={vi.fn()}
      />,
    );
    await user.upload(
      screen.getByLabelText('Choose image'),
      new File([new Uint8Array([1, 2, 3])], 'framed.png', { type: 'image/png' }),
    );
    expect(await screen.findByLabelText('Confirmed depth (mm)')).toHaveValue(65);
    await user.selectOptions(screen.getByLabelText('Product type'), 'flat_sign');
    expect(screen.getByLabelText('Confirmed depth (mm)')).toHaveValue(12);
    await user.clear(screen.getByLabelText('Confirmed width (mm)'));
    await user.type(screen.getByLabelText('Confirmed width (mm)'), '25001');
    const confirm = screen
      .getByRole('heading', { name: 'Confirm manufacturing data' })
      .closest('section')!;
    await user.click(within(confirm).getByLabelText('No screws'));
    await user.click(
      within(confirm).getByLabelText(
        /I confirm these manufacturing dimensions, materials, thickness and hardware/,
      ),
    );
    expect(screen.getByRole('button', { name: 'Build editable model' })).toBeDisabled();
  });

  it('previews an empty-MIME JPEG from the file bytes instead of labelling it PNG', async () => {
    propose.mockResolvedValue({
      proposal: { ...proposal, filename: 'shop.jpg', mimeType: 'image/jpeg' },
    });
    render(
      <ImageDesignWorkspace
        project={{ id: 'p1', name: 'Lobby', orgId: 'o1', createdAt: '' }}
        onOpenCad={vi.fn()}
        onOpenOutputs={vi.fn()}
      />,
    );
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'shop.jpg', { type: '' });
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => new Uint8Array([0xff, 0xd8, 0xff]).buffer,
    });
    fireEvent.drop(screen.getByText(/PNG, JPEG or WebP/).closest('.sc-file-picker')!, {
      dataTransfer: { types: ['Files'], files: [file] },
    });
    expect(await screen.findByAltText('Uploaded design shop.jpg')).toHaveAttribute(
      'src',
      'blob:preview',
    );
    expect(URL.createObjectURL).toHaveBeenCalledWith(file);
    await waitFor(() =>
      expect(propose).toHaveBeenCalledWith('token', 'p1', {
        filename: 'shop.jpg',
        mimeType: 'application/octet-stream',
        dataBase64: '/9j/',
      }),
    );
  });
});
