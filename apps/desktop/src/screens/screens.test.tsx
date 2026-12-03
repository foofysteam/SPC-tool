import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { useAuth } from '../state/auth';

vi.mock('../components/Viewport', () => ({ default: () => <div data-testid="viewport" /> }));

const user = (over: Record<string, unknown> = {}) => ({
  id: 'u1',
  email: 'a@b.test',
  name: 'Ada',
  role: 'designer',
  orgId: 'o1',
  disabled: false,
  mustChangePassword: false,
  expiresAt: null,
  maxDevices: 2,
  createdAt: '',
  lastLoginAt: null,
  ...over,
});
const pair = (over: Record<string, unknown> = {}) => ({
  accessToken: 'access-1',
  refreshToken: 'refresh-token-value-1',
  expiresIn: 900,
  user: user(over),
});

type Handler = (url: string, init?: RequestInit) => { status: number; body?: unknown };

function mockFetch(handler: Handler) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const { status, body } = handler(url, init);
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

beforeEach(() => {
  useAuth.setState({ status: 'loading', user: null, accessToken: null, error: null });
});
afterEach(() => vi.unstubAllGlobals());

describe('desktop shell', () => {
  it('shows the login screen when no session is stored', async () => {
    mockFetch(() => ({ status: 500 }));
    render(<App />);
    expect(await screen.findByRole('form', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('shows an error for rejected credentials and stays on login', async () => {
    mockFetch(() => ({
      status: 401,
      body: { error: { code: 'invalid_credentials', message: 'Invalid email or password' } },
    }));
    render(<App />);
    await userEvent.type(await screen.findByLabelText('Email'), 'a@b.test');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');
    expect(screen.getByRole('form', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('logs in and lands on an empty workspace, storing the refresh token', async () => {
    const fetchMock = mockFetch((url) => {
      if (url.endsWith('/v1/auth/login')) return { status: 200, body: pair() };
      if (url.endsWith('/v1/projects')) return { status: 200, body: { projects: [] } };
      return { status: 404 };
    });
    render(<App />);
    await userEvent.type(await screen.findByLabelText('Email'), 'a@b.test');
    await userEvent.type(screen.getByLabelText('Password'), 'correct-password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Empty workspace' })).toBeInTheDocument();
    expect(screen.getByText('designer')).toBeInTheDocument();
    expect(localStorage.getItem('spc.dev-insecure.refresh-token')).toBe('refresh-token-value-1');
    const loginCall = fetchMock.mock.calls.find(([u]) => u.endsWith('/v1/auth/login'))!;
    expect(JSON.parse(String(loginCall[1]?.body))).toMatchObject({
      email: 'a@b.test',
      deviceId: expect.any(String),
    });
  });

  it('restores a session from the stored refresh token', async () => {
    localStorage.setItem('spc.dev-insecure.refresh-token', 'old-refresh-token-value');
    mockFetch((url) => {
      if (url.endsWith('/v1/auth/refresh')) return { status: 200, body: pair() };
      if (url.endsWith('/v1/projects'))
        return {
          status: 200,
          body: { projects: [{ id: 'p1', name: 'Lobby sign', orgId: 'o1', createdAt: '' }] },
        };
      return { status: 404 };
    });
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Lobby sign' })).toBeInTheDocument();
    expect(localStorage.getItem('spc.dev-insecure.refresh-token')).toBe('refresh-token-value-1');
  });

  it('clears an invalid stored session and returns to login', async () => {
    localStorage.setItem('spc.dev-insecure.refresh-token', 'revoked-refresh-token');
    mockFetch(() => ({
      status: 401,
      body: { error: { code: 'unauthorized', message: 'Invalid refresh token' } },
    }));
    render(<App />);
    expect(await screen.findByRole('form', { name: 'Sign in' })).toBeInTheDocument();
    expect(localStorage.getItem('spc.dev-insecure.refresh-token')).toBeNull();
  });

  it('forces a password change for temporary credentials', async () => {
    mockFetch((url) => {
      if (url.endsWith('/v1/auth/login'))
        return { status: 200, body: pair({ mustChangePassword: true }) };
      if (url.endsWith('/v1/auth/change-password')) return { status: 204 };
      if (url.endsWith('/v1/projects')) return { status: 200, body: { projects: [] } };
      return { status: 404 };
    });
    render(<App />);
    await userEvent.type(await screen.findByLabelText('Email'), 'a@b.test');
    await userEvent.type(screen.getByLabelText('Password'), 'temp-password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('form', { name: 'Change password' })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Temporary password'), 'temp-password');
    await userEvent.type(screen.getByLabelText(/^New password/), 'a-brand-new-password');
    await userEvent.type(screen.getByLabelText('Confirm new password'), 'a-brand-new-password');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Empty workspace' })).toBeInTheDocument(),
    );
  });

  it('signs out and revokes the session server-side', async () => {
    const fetchMock = mockFetch((url) => {
      if (url.endsWith('/v1/auth/login')) return { status: 200, body: pair() };
      if (url.endsWith('/v1/projects')) return { status: 200, body: { projects: [] } };
      if (url.endsWith('/v1/auth/logout')) return { status: 204 };
      return { status: 404 };
    });
    render(<App />);
    await userEvent.type(await screen.findByLabelText('Email'), 'a@b.test');
    await userEvent.type(screen.getByLabelText('Password'), 'correct-password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('form', { name: 'Sign in' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([u]) => u.endsWith('/v1/auth/logout'))).toBe(true);
    expect(localStorage.getItem('spc.dev-insecure.refresh-token')).toBeNull();
  });
});
