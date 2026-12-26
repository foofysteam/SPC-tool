import { z } from 'zod';
import { requireIdentity, requireTeamRole } from '../../../cursor/identity';
import { load, ownerKey, save, scopeFor } from '../../../server/store';
import { designSchema } from '../../../studio/model';

export const dynamic = 'force-dynamic';
const input = z.strictObject({
  revision: z.int().nonnegative(),
  scope: z.string().length(64),
  design: designSchema,
});
const respond = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

async function teamViewer(req: Request) {
  const identity = await requireIdentity(req);
  if (identity instanceof Response) return identity;
  const viewer = requireTeamRole(identity, ['admin', 'member']);
  if (viewer instanceof Response) return viewer;
  if (viewer.kind !== 'person') return respond({ error: 'Team member sign-in required.' }, 403);
  return { owner: ownerKey(viewer), name: viewer.name || 'Team member' };
}

export async function GET(req: Request) {
  const viewer = await teamViewer(req);
  if (viewer instanceof Response) return viewer;
  try {
    return respond({ snapshot: await load(viewer.owner), name: viewer.name });
  } catch {
    return respond({ error: 'Could not open your sample. Try again.' }, 503);
  }
}

export async function PUT(req: Request) {
  const viewer = await teamViewer(req);
  if (viewer instanceof Response) return viewer;
  if (req.headers.get('sec-fetch-site') !== 'same-origin')
    return respond({ error: 'Use the Studio page to save.' }, 403);
  if (!req.headers.get('content-type')?.startsWith('application/json'))
    return respond({ error: 'Expected JSON.' }, 415);
  const raw = await req.text();
  if (raw.length > 8192) return respond({ error: 'Design too large.' }, 413);
  let parsed;
  try {
    parsed = input.safeParse(JSON.parse(raw));
  } catch {
    return respond({ error: 'Invalid request.' }, 400);
  }
  if (!parsed.success) return respond({ error: 'Check dimensions and part specifications.' }, 400);
  const { scope, revision, design } = parsed.data;
  if (scope !== scopeFor(viewer.owner))
    return respond({ error: 'Account changed. Reload Studio.' }, 409);
  try {
    const snapshot = await save(viewer.owner, revision, design);
    return snapshot
      ? respond({ snapshot })
      : respond(
          { error: 'Another tab saved first. Reload the latest revision before editing.' },
          409,
        );
  } catch {
    return respond({ error: 'Save failed. Your edits are still open. Retry saving.' }, 503);
  }
}
