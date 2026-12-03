import { useState, type FormEvent } from 'react';
import { useAuth } from '../state/auth';

export function LoginScreen() {
  const login = useAuth((s) => s.login);
  const storedError = useAuth((s) => s.error);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }

  const message = error ?? storedError;

  return (
    <div className="center">
      <form className="card login" onSubmit={submit} aria-label="Sign in">
        <h1>SpaceCrafter Studio</h1>
        <p className="muted">Sign in with the credentials issued to you by SpaceCrafter.</p>
        <label>
          Email
          <input
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </label>
        <label>
          Password
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {message && (
          <div role="alert" className="error">
            {message}
          </div>
        )}
        <button className="btn" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <p className="muted small">No account? Access is by invitation only.</p>
      </form>
    </div>
  );
}
