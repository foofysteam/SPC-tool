import { NextResponse, type NextRequest } from 'next/server';
import type { TokenPair } from '@spc/shared';
import { isAllowedPath, isSameOrigin } from '@/lib/bff-guard';
import { API_URL, clearSessionCookies, readSession, setSessionCookies } from '@/lib/session';

async function forward(req: NextRequest, path: string[]) {
  const apiPath = path.join('/');
  if (!isAllowedPath(apiPath)) {
    return NextResponse.json(
      { error: { code: 'not_found', message: 'Not found' } },
      { status: 404 },
    );
  }
  if (req.method !== 'GET' && !isSameOrigin(req.headers)) {
    return NextResponse.json(
      { error: { code: 'forbidden', message: 'Bad origin' } },
      { status: 403 },
    );
  }
  const session = await readSession();
  if (!session.accessToken && !session.refreshToken) {
    return NextResponse.json(
      { error: { code: 'unauthorized', message: 'Not signed in' } },
      { status: 401 },
    );
  }
  const body = req.method === 'GET' || req.method === 'DELETE' ? undefined : await req.text();
  const call = (token: string | undefined) =>
    fetch(`${API_URL}/${apiPath}${req.nextUrl.search}`, {
      method: req.method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body,
      cache: 'no-store',
    });

  let upstream = await call(session.accessToken);
  let refreshed: TokenPair | null = null;
  if (upstream.status === 401 && session.refreshToken) {
    const r = await fetch(`${API_URL}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: session.refreshToken, deviceId: session.deviceId }),
    });
    if (!r.ok) {
      const res = NextResponse.json(
        { error: { code: 'unauthorized', message: 'Session expired' } },
        { status: 401 },
      );
      clearSessionCookies(res);
      return res;
    }
    refreshed = (await r.json()) as TokenPair;
    upstream = await call(refreshed.accessToken);
  }
  const text = await upstream.text();
  const res = new NextResponse(text || null, {
    status: upstream.status,
    headers: text ? { 'content-type': 'application/json' } : {},
  });
  if (refreshed) setSessionCookies(res, refreshed, session.deviceId);
  return res;
}

type Ctx = { params: Promise<{ path: string[] }> };
const handler = async (req: NextRequest, ctx: Ctx) => forward(req, (await ctx.params).path);
export { handler as GET, handler as POST, handler as PATCH, handler as PUT, handler as DELETE };
