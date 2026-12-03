import { NextResponse, type NextRequest } from 'next/server';
import { isSameOrigin } from '@/lib/bff-guard';
import { API_URL, clearSessionCookies, readSession } from '@/lib/session';

export async function POST(req: NextRequest) {
  if (!isSameOrigin(req.headers))
    return NextResponse.json(
      { error: { code: 'forbidden', message: 'Bad origin' } },
      { status: 403 },
    );
  const { refreshToken } = await readSession();
  if (refreshToken) {
    await fetch(`${API_URL}/v1/auth/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    }).catch(() => undefined);
  }
  const res = NextResponse.json({ ok: true });
  clearSessionCookies(res);
  return res;
}
