'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { OrgDto, PublicUser, ProjectDto } from '@spc/shared';
import { Shell } from '@/components/Shell';
import { api, ApiError } from '@/lib/client-api';

export default function UsersPage() {
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [orgs, setOrgs] = useState<OrgDto[]>([]);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [role, setRole] = useState<'admin' | 'designer' | 'client'>('designer');
  const [orgId, setOrgId] = useState('');
  const [secret, setSecret] = useState<{ email: string; password: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [u, o, p] = await Promise.all([
        api<{ users: PublicUser[] }>('GET', 'v1/admin/users'),
        api<{ orgs: OrgDto[] }>('GET', 'v1/admin/orgs'),
        api<{ projects: ProjectDto[] }>('GET', 'v1/projects'),
      ]);
      setUsers(u.users);
      setOrgs(o.orgs);
      setProjects(p.projects);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to load');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const clientOrgs = orgs.filter((o) => o.kind === 'client');

  async function run(fn: () => Promise<void>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Request failed');
    }
  }

  function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const projectIds = data.getAll('projectIds').map(String);
    const expires = String(data.get('expiresAt') ?? '');
    void run(async () => {
      const res = await api<{ user: PublicUser; temporaryPassword: string }>(
        'POST',
        'v1/admin/users',
        {
          name: data.get('name'),
          email: data.get('email'),
          role,
          orgId: role === 'client' ? orgId : undefined,
          maxDevices: Number(data.get('maxDevices') || 2),
          expiresAt: expires ? new Date(expires).toISOString() : undefined,
          projectIds: role === 'client' ? projectIds : undefined,
        },
      );
      setSecret({ email: res.user.email, password: res.temporaryPassword });
      form.reset();
    });
  }

  return (
    <Shell>
      <h2>Users &amp; seats</h2>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {secret && (
        <div className="secret" role="status">
          One-time credential for {secret.email}: <strong>{secret.password}</strong>
          <br />
          Copy it now; it cannot be shown again. The user must change it at first sign-in.{' '}
          <button className="btn ghost" onClick={() => setSecret(null)}>
            Dismiss
          </button>
        </div>
      )}

      <div className="card">
        <form className="row" onSubmit={create}>
          <label>
            Name
            <input name="name" required />
          </label>
          <label>
            Email
            <input name="email" type="email" required />
          </label>
          <label>
            Role
            <select value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
              <option value="designer">designer (internal)</option>
              <option value="admin">admin (internal)</option>
              <option value="client">client (external)</option>
            </select>
          </label>
          {role === 'client' && (
            <>
              <label>
                Client organization
                <select value={orgId} onChange={(e) => setOrgId(e.target.value)} required>
                  <option value="">Select…</option>
                  {clientOrgs.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Projects
                <select name="projectIds" multiple size={3}>
                  {projects
                    .filter((p) => p.orgId === orgId)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </label>
            </>
          )}
          <label>
            Max devices
            <input name="maxDevices" type="number" min={1} max={20} defaultValue={2} />
          </label>
          <label>
            Seat expires
            <input name="expiresAt" type="date" />
          </label>
          <button className="btn">Issue credentials</button>
        </form>
      </div>

      <h3>All users</h3>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Status</th>
              <th>Expires</th>
              <th>Last login</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td>{u.email}</td>
                <td>{u.role}</td>
                <td>
                  <span className={`badge ${u.disabled ? 'off' : ''}`}>
                    {u.disabled ? 'disabled' : 'active'}
                  </span>
                  {u.mustChangePassword && <span className="badge"> pending first login</span>}
                </td>
                <td>{u.expiresAt ? new Date(u.expiresAt).toLocaleDateString() : '—'}</td>
                <td>{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : 'never'}</td>
                <td className="actions">
                  <button
                    className={`btn ghost ${u.disabled ? '' : 'danger'}`}
                    onClick={() =>
                      run(async () => {
                        await api('PATCH', `v1/admin/users/${u.id}`, { disabled: !u.disabled });
                      })
                    }
                  >
                    {u.disabled ? 'Enable' : 'Disable'}
                  </button>
                  <button
                    className="btn ghost"
                    onClick={() =>
                      run(async () => {
                        const r = await api<{ temporaryPassword: string }>(
                          'POST',
                          `v1/admin/users/${u.id}/reset-credentials`,
                        );
                        setSecret({ email: u.email, password: r.temporaryPassword });
                      })
                    }
                  >
                    Reset credentials
                  </button>
                  <button
                    className="btn ghost"
                    onClick={() =>
                      run(async () => {
                        await api('POST', `v1/admin/users/${u.id}/revoke-sessions`);
                      })
                    }
                  >
                    Revoke sessions
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Shell>
  );
}
