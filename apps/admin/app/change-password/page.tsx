'use client';

import { useState, type FormEvent } from 'react';
import { api, ApiError } from '@/lib/client-api';

export default function ChangePasswordPage() {
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    if (data.get('newPassword') !== data.get('confirm')) {
      setError('Passwords do not match');
      return;
    }
    try {
      await api('POST', 'v1/auth/change-password', {
        currentPassword: data.get('currentPassword'),
        newPassword: data.get('newPassword'),
      });
      window.location.href = '/users';
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to change password');
    }
  }

  return (
    <div className="login card">
      <h2>Set a new password</h2>
      <form onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
        <label>
          Temporary / current password
          <input name="currentPassword" type="password" required />
        </label>
        <label>
          New password (12+ characters)
          <input name="newPassword" type="password" minLength={12} required />
        </label>
        <label>
          Confirm new password
          <input name="confirm" type="password" minLength={12} required />
        </label>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <button className="btn">Change password</button>
      </form>
    </div>
  );
}
