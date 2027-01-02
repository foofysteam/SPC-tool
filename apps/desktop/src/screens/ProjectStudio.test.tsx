import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectStudio } from './ProjectStudio';

const list = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({ projectsApi: { list } }));
vi.mock('./ConceptWorkspace', () => ({
  ConceptWorkspace: ({ project }: { project: { name: string } }) => (
    <p>{project.name} references</p>
  ),
}));
vi.mock('./CadStudio', () => ({ CadStudio: () => <p>CAD workspace</p> }));
vi.mock('./ImageDesignWorkspace', () => ({
  ImageDesignWorkspace: () => <p>Image design workspace</p>,
}));
vi.mock('../state/auth', () => {
  const state = {
    user: { name: 'Designer', role: 'designer' },
    authed: (fn: (token: string) => unknown) => fn('token'),
    logout: vi.fn(),
  };
  return { useAuth: (select: (s: typeof state) => unknown) => select(state) };
});

describe('project studio navigation', () => {
  beforeEach(() => list.mockReset());

  it('distinguishes a failed request from an empty project list, and retries', async () => {
    list.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ projects: [] });
    render(<ProjectStudio />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Projects couldn’t load');
    expect(screen.queryByText('No projects assigned')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry projects' }));
    expect(await screen.findByText('No projects assigned')).toBeInTheDocument();
  });

  it('isolates projects across keyboard-accessible views', async () => {
    list.mockResolvedValue({
      projects: [
        { id: 'one', name: 'Atrium', description: 'Reception', status: 'active' },
        { id: 'two', name: 'North wall', description: null, status: 'active' },
      ],
    });
    render(<ProjectStudio />);
    fireEvent.click(await screen.findByRole('button', { name: /open atrium/i }));
    expect(await screen.findByText('Atrium references')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'From image' }));
    expect(await screen.findByText('Image design workspace')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'CAD' }));
    expect(await screen.findByText('CAD workspace')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'All projects' }));
    fireEvent.click(await screen.findByRole('button', { name: /open north wall/i }));
    expect(await screen.findByText('North wall references')).toBeInTheDocument();
    expect(screen.queryByText('Atrium references')).not.toBeInTheDocument();
  });

  it('lets a keyboard user clear a search and returns focus to the field', async () => {
    const user = userEvent.setup();
    list.mockResolvedValue({ projects: [{ id: 'one', name: 'Atrium' }] });
    render(<ProjectStudio />);
    const search = await screen.findByRole('searchbox');
    await user.type(search, 'no results');
    expect(await screen.findByText(/no projects match/i)).toBeVisible();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Clear search' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(search).toHaveFocus();
    expect(search).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Open Atrium' })).toBeVisible();
  });
});
