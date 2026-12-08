import { DEFAULT_KB_CATALOG } from '@spc/shared';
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
  localStorage.clear();
  useAuth.setState({ status: 'loading', user: null, accessToken: null, error: null });
});
afterEach(() => vi.unstubAllGlobals());

describe('desktop shell & studio workspace', () => {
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
      if (url.endsWith('/v1/kb'))
        return {
          status: 200,
          body: { kb: { version: 1, catalog: DEFAULT_KB_CATALOG, notes: null, updatedAt: '' } },
        };
      if (url.endsWith('/v1/models/status')) return { status: 200, body: { providers: [] } };
      return { status: 404 };
    });
    render(<App />);
    await userEvent.type(await screen.findByLabelText('Email'), 'a@b.test');
    await userEvent.type(screen.getByLabelText('Password'), 'correct-password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Your projects' })).toBeInTheDocument();
    expect(await screen.findByText('No projects assigned')).toBeInTheDocument();
    expect(screen.getByText('designer')).toBeInTheDocument();
    expect(localStorage.getItem('spc.dev-insecure.refresh-token')).toBe('refresh-token-value-1');
    const loginCall = fetchMock.mock.calls.find(([u]) => u.endsWith('/v1/auth/login'))!;
    expect(JSON.parse(String(loginCall[1]?.body))).toMatchObject({
      email: 'a@b.test',
      deviceId: expect.any(String),
    });
  });

  it('restores a session from the stored refresh token and loads project studio tools', async () => {
    localStorage.setItem('spc.dev-insecure.refresh-token', 'old-refresh-token-value');
    mockFetch((url) => {
      if (url.endsWith('/v1/auth/refresh')) return { status: 200, body: pair() };
      if (url.endsWith('/v1/projects'))
        return {
          status: 200,
          body: { projects: [{ id: 'p1', name: 'Lobby sign', orgId: 'o1', createdAt: '' }] },
        };
      if (url.endsWith('/v1/kb'))
        return {
          status: 200,
          body: { kb: { version: 1, catalog: DEFAULT_KB_CATALOG, notes: null, updatedAt: '' } },
        };
      if (url.endsWith('/v1/models/status'))
        return {
          status: 200,
          body: {
            providers: [
              {
                id: 'gemini',
                model: 'gemini',
                configured: false,
                supportsImageGeneration: true,
                envVar: 'GEMINI_API_KEY',
                tasks: ['image-generation'],
              },
            ],
          },
        };
      if (url.endsWith('/v1/projects/p1/assets')) return { status: 200, body: { assets: [] } };
      if (url.endsWith('/v1/projects/p1/concepts')) return { status: 200, body: { concepts: [] } };
      return { status: 404 };
    });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open Lobby sign' }));
    expect(await screen.findByRole('heading', { name: 'Lobby sign' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Concepts' })).toHaveAttribute(
      'aria-current',
      'page',
    );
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
      if (url.endsWith('/v1/kb'))
        return {
          status: 200,
          body: { kb: { version: 1, catalog: DEFAULT_KB_CATALOG, notes: null, updatedAt: '' } },
        };
      if (url.endsWith('/v1/models/status')) return { status: 200, body: { providers: [] } };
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
      expect(screen.getByRole('heading', { name: 'Your projects' })).toBeInTheDocument(),
    );
  });

  it('signs out and revokes the session server-side', async () => {
    const fetchMock = mockFetch((url) => {
      if (url.endsWith('/v1/auth/login')) return { status: 200, body: pair() };
      if (url.endsWith('/v1/projects')) return { status: 200, body: { projects: [] } };
      if (url.endsWith('/v1/kb'))
        return {
          status: 200,
          body: { kb: { version: 1, catalog: DEFAULT_KB_CATALOG, notes: null, updatedAt: '' } },
        };
      if (url.endsWith('/v1/models/status')) return { status: 200, body: { providers: [] } };
      if (url.endsWith('/v1/auth/logout')) return { status: 204 };
      return { status: 404 };
    });
    render(<App />);
    await userEvent.type(await screen.findByLabelText('Email'), 'a@b.test');
    await userEvent.type(screen.getByLabelText('Password'), 'correct-password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('form', { name: 'Sign in' })).toBeInTheDocument();
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => u.endsWith('/v1/auth/logout'))).toBe(true),
    );
    expect(localStorage.getItem('spc.dev-insecure.refresh-token')).toBeNull();
  });

  it('validates DFM and shows graceful missing-API-key warning during concept generation', async () => {
    localStorage.setItem('spc.dev-insecure.refresh-token', 'tok-1');
    mockFetch((url) => {
      if (url.endsWith('/v1/auth/refresh')) return { status: 200, body: pair() };
      if (url.endsWith('/v1/projects'))
        return {
          status: 200,
          body: { projects: [{ id: 'p1', name: 'Flagship', orgId: 'o1', createdAt: '' }] },
        };
      if (url.endsWith('/v1/kb'))
        return {
          status: 200,
          body: { kb: { version: 1, catalog: DEFAULT_KB_CATALOG, notes: null, updatedAt: '' } },
        };
      if (url.endsWith('/v1/models/status')) return { status: 200, body: { providers: [] } };
      if (url.endsWith('/v1/projects/p1/assets')) return { status: 200, body: { assets: [] } };
      if (url.endsWith('/v1/projects/p1/concepts')) return { status: 200, body: { concepts: [] } };
      if (url.endsWith('/v1/projects/p1/dfm/validate'))
        return {
          status: 200,
          body: {
            kbVersion: 1,
            report: {
              status: 'fail',
              violations: [
                {
                  code: 'PVC_ON_LASER_BLOCKED',
                  severity: 'error',
                  process: 'laser_co2',
                  message: 'PVC releases toxic hydrogen chloride gas on laser cutters.',
                },
              ],
              compiledConstraintsSummary: 'Test spec',
            },
          },
        };
      if (url.endsWith('/v1/projects/p1/concepts/generate'))
        return {
          status: 503,
          body: {
            error: {
              code: 'model_not_configured',
              message: 'No image provider API keys configured.',
              missingKeys: ['GEMINI_API_KEY', 'OPENAI_API_KEY'],
            },
            concept: {
              id: 'c1',
              projectId: 'p1',
              createdBy: 'u1',
              prompt: 'Lobby halo sign',
              compiledPrompt: '1800×450×50 mm Stainless Steel 304',
              negativeConstraints: '',
              provider: null,
              model: null,
              promptCompiler: 'deterministic-kb-fallback',
              kbVersion: 1,
              status: 'failed',
              errorCode: 'model_not_configured',
              errorMessage: 'No image provider API keys configured.',
              imageAssetId: null,
              imageUrl: null,
              dfmReport: {
                status: 'pass',
                violations: [],
                compiledConstraintsSummary: 'ok',
              },
              referenceSummary: {
                sitePhotoAssetId: null,
                brandLogoAssetIds: [],
                styleRefAssetIds: [],
                brandPdfAssetId: null,
                selectedPdfPages: [],
                processIds: [],
              },
              createdAt: '',
            },
          },
        };
      return { status: 404 };
    });

    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open Flagship' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Validate Manufacturability' }),
    );
    expect(
      await screen.findByText(/PVC releases toxic hydrogen chloride gas/i),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Generate Concept' }));
    expect(await screen.findByText(/No image provider is configured/i)).toBeVisible();
    expect(screen.getByText('Image not generated')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Compile Prompt' })).toBeEnabled();
  });
});
