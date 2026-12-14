'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

export function Shell({ children }: { children: ReactNode }) {
  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    window.location.href = '/login';
  }
  return (
    <div className="shell">
      <nav className="nav">
        <h1>SpaceCrafter Admin</h1>
        <Link href="/users">Users &amp; seats</Link>
        <Link href="/projects">Clients &amp; projects</Link>
        <Link href="/kb">Shop KB &amp; DFM</Link>
        <Link href="/audit">Audit log</Link>
        <button onClick={logout}>Sign out</button>
      </nav>
      <main className="main">{children}</main>
    </div>
  );
}
