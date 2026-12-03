'use client';

import { useState, type FormEvent } from 'react';

export default function LoginPage() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const data = new FormData(e.currentTarget);
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: data.get('email'), password: data.get('password') }),
    });
    const json = await res.json();
    if (res.ok) {
      window.location.href = json.user?.mustChangePassword ? '/change-password' : '/users';
    } else {
      setError(json.error?.message ?? 'Sign-in failed');
      setBusy(false);
    }
  }

  return (
    <div className="login card">
      <h2>Admin sign-in</h2>
      <form onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
        <label>
          Email
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <button className="btn" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <p style={{ color: 'var(--muted)', fontSize: 12 }}>
        Access is by issued credentials only. Temporary passwords must be changed at first sign-in.
      </p>
    </div>
  );
}
