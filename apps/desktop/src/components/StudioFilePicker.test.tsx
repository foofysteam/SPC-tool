import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { isNativeDesktop, pickImportFile } from '../lib/desktop-files';
import { StudioFilePicker } from './StudioFilePicker';

vi.mock('../lib/desktop-files', () => ({
  isNativeDesktop: vi.fn(),
  pickImportFile: vi.fn(),
}));

const props = { label: 'Choose STEP file', kind: 'step', accept: '.step,.stp' } as const;
const fixture = new File(['ISO-10303-21;'], 'sample.step', { type: 'model/step' });

beforeEach(() => vi.resetAllMocks());

it('opens the native picker by keyboard and imports the selected file', async () => {
  vi.mocked(isNativeDesktop).mockReturnValue(true);
  vi.mocked(pickImportFile).mockResolvedValue(fixture);
  const onFile = vi.fn();
  render(<StudioFilePicker {...props} onFile={onFile} />);
  const user = userEvent.setup();
  await user.tab();
  expect(screen.getByRole('button', { name: props.label })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(pickImportFile).toHaveBeenCalledWith('step');
  await waitFor(() => expect(onFile).toHaveBeenCalledWith(fixture));
});

it('supports browser input, drop, and safe picker cancellation', async () => {
  const onFile = vi.fn();
  const { rerender } = render(<StudioFilePicker {...props} onFile={onFile} />);
  const input = screen.getByLabelText(props.label);
  await userEvent.upload(input, fixture);
  expect(onFile).toHaveBeenCalledWith(fixture);
  fireEvent.drop(input, { dataTransfer: { files: [fixture], types: ['Files'] } });
  expect(onFile).toHaveBeenCalledTimes(2);
  vi.mocked(isNativeDesktop).mockReturnValue(true);
  vi.mocked(pickImportFile).mockResolvedValue(null);
  rerender(<StudioFilePicker {...props} onFile={onFile} />);
  await userEvent.click(screen.getByRole('button', { name: props.label }));
  expect(onFile).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
});
