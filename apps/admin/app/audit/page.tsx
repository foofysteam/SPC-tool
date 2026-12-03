'use client';

import { useEffect, useState } from 'react';
import { Shell } from '@/components/Shell';
import { api, ApiError } from '@/lib/client-api';

interface Entry {
  id: string;
  actorId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  createdAt: string;
}

export default function AuditPage() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ entries: Entry[] }>('GET', 'v1/admin/audit')
      .then((r) => setEntries(r.entries))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Failed to load'));
  }, []);

  return (
    <Shell>
      <h2>Audit log</h2>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Action</th>
              <th>Target</th>
              <th>Actor</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id}>
                <td>{new Date(e.createdAt).toLocaleString()}</td>
                <td>{e.action}</td>
                <td>{e.targetType ? `${e.targetType}:${e.targetId?.slice(0, 8)}` : '—'}</td>
                <td>{e.actorId?.slice(0, 8) ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Shell>
  );
}
