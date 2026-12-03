import { NextResponse, type NextRequest } from 'next/server';
import { loginRequestSchema, type TokenPair } from '@spc/shared';
import { isSameOrigin } from '@/lib/bff-guard';
import { API_URL, readSession, setSessionCookies } from '@/lib/session';

export async function POST(req: NextRequest) {
  if (!isSameOrigin(req.headers))
    return NextResponse.json(
      { error: { code: 'forbidden', message: 'Bad origin' } },
      { status: 403 },
    );
  const body = (await req.json().catch(() => null)) as { email?: string; password?: string } | null;
  const { deviceId } = await readSession();
  const parsed = loginRequestSchema.safeParse({ ...body, deviceId, deviceName: 'Admin portal' });
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: 'validation_error', message: 'Email and password are required' } },
      { status: 400 },
    );
  }
  const upstream = await fetch(`${API_URL}/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(parsed.data),
  });
  const json = await upstream.json();
  if (!upstream.ok) return NextResponse.json(json, { status: upstream.status });
  const pair = json as TokenPair;
  if (pair.user.role !== 'admin') {
    await fetch(`${API_URL}/v1/auth/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: pair.refreshToken }),
    });
    return NextResponse.json(
      { error: { code: 'forbidden', message: 'Admin access required' } },
      { status: 403 },
    );
  }
  const res = NextResponse.json({ user: pair.user });
  setSessionCookies(res, pair, parsed.data.deviceId);
  return res;
}
