import { cookies } from 'next/headers';
import type { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import type { TokenPair } from '@spc/shared';

export const API_URL = process.env.API_URL ?? 'http://127.0.0.1:4000';
export const AT_COOKIE = 'spc_at';
export const RT_COOKIE = 'spc_rt';
export const DEVICE_COOKIE = 'spc_dev';

const base = {
  httpOnly: true,
  sameSite: 'strict' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/',
};

export function setSessionCookies(res: NextResponse, pair: TokenPair, deviceId: string) {
  res.cookies.set(AT_COOKIE, pair.accessToken, { ...base, maxAge: pair.expiresIn });
  res.cookies.set(RT_COOKIE, pair.refreshToken, { ...base, maxAge: 30 * 24 * 3600 });
  res.cookies.set(DEVICE_COOKIE, deviceId, { ...base, maxAge: 365 * 24 * 3600 });
}

export function clearSessionCookies(res: NextResponse) {
  res.cookies.delete(AT_COOKIE);
  res.cookies.delete(RT_COOKIE);
}

export async function readSession() {
  const jar = await cookies();
  return {
    accessToken: jar.get(AT_COOKIE)?.value,
    refreshToken: jar.get(RT_COOKIE)?.value,
    deviceId: jar.get(DEVICE_COOKIE)?.value ?? randomUUID(),
  };
}
