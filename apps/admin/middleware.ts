import { NextResponse, type NextRequest } from 'next/server';

export function middleware(req: NextRequest) {
  const signedIn = req.cookies.has('spc_at') || req.cookies.has('spc_rt');
  const { pathname } = req.nextUrl;
  if (!signedIn && pathname !== '/login') {
    return NextResponse.redirect(new URL('/login', req.url));
  }
  if (signedIn && pathname === '/login') {
    return NextResponse.redirect(new URL('/users', req.url));
  }
  return NextResponse.next();
}

export const config = { matcher: ['/((?!api|_next|favicon.ico).*)'] };
