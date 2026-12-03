'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { OrgDto, PublicUser, ProjectDto } from '@spc/shared';
import { Shell } from '@/components/Shell';
import { api, ApiError } from '@/lib/client-api';

export default function ProjectsPage() {
  const [orgs, setOrgs] = useState<OrgDto[]>([]);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [members, setMembers] = useState<Record<string, PublicUser[]>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [o, p, u] = await Promise.all([
        api<{ orgs: OrgDto[] }>('GET', 'v1/admin/orgs'),
        api<{ projects: ProjectDto[] }>('GET', 'v1/projects'),
        api<{ users: PublicUser[] }>('GET', 'v1/admin/users'),
      ]);
      setOrgs(o.orgs);
      setProjects(p.projects);
      setUsers(u.users);
      const entries = await Promise.all(
        p.projects.map(async (proj) => {
          const m = await api<{ members: PublicUser[] }>(
            'GET',
            `v1/admin/projects/${proj.id}/members`,
          );
          return [proj.id, m.members] as const;
        }),
      );
      setMembers(Object.fromEntries(entries));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to load');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(fn: () => Promise<void>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Request failed');
    }
  }

  const createOrg = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    void run(async () => {
      await api('POST', 'v1/admin/orgs', { name: data.get('name'), kind: 'client' });
      form.reset();
    });
  };

  const createProject = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    void run(async () => {
      await api('POST', 'v1/admin/projects', { name: data.get('name'), orgId: data.get('orgId') });
      form.reset();
    });
  };

  return (
    <Shell>
      <h2>Clients &amp; projects</h2>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="card">
        <form className="row" onSubmit={createOrg}>
          <label>
            New client organization
            <input name="name" required />
          </label>
          <button className="btn">Add client</button>
        </form>
      </div>
      <h3>Projects</h3>
      <div className="card">
        <form className="row" onSubmit={createProject}>
          <label>
            Project name
            <input name="name" required />
          </label>
          <label>
            Organization
            <select name="orgId" required>
              <option value="">Select…</option>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} ({o.kind})
                </option>
              ))}
            </select>
          </label>
          <button className="btn">Create project</button>
        </form>
      </div>
      <div className="card" style={{ marginTop: 12 }}>
        <table>
          <thead>
            <tr>
              <th>Project</th>
              <th>Organization</th>
              <th>Client members</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {projects.map((p) => {
              const current = members[p.id] ?? [];
              const candidates = users.filter(
                (u) =>
                  u.role === 'client' && u.orgId === p.orgId && !current.some((m) => m.id === u.id),
              );
              return (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td>{orgs.find((o) => o.id === p.orgId)?.name}</td>
                  <td>
                    {current.map((m) => (
                      <span key={m.id} className="badge" style={{ marginRight: 4 }}>
                        {m.email}{' '}
                        <a
                          href="#"
                          onClick={(e) => {
                            e.preventDefault();
                            void run(async () => {
                              await api('DELETE', `v1/admin/projects/${p.id}/members/${m.id}`);
                            });
                          }}
                        >
                          ×
                        </a>
                      </span>
                    ))}
                    {current.length === 0 && '—'}
                  </td>
                  <td>
                    {candidates.length > 0 && (
                      <select
                        defaultValue=""
                        onChange={(e) => {
                          const id = e.target.value;
                          if (id)
                            void run(async () => {
                              await api('PUT', `v1/admin/projects/${p.id}/members/${id}`);
                            });
                        }}
                      >
                        <option value="">Assign client…</option>
                        {candidates.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.email}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Shell>
  );
}
