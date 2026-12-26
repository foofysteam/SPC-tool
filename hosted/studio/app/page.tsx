import { headers } from 'next/headers';
import { requireIdentity, requireTeamRole } from '../cursor/identity';
import Studio from '../studio/Studio';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const identity = await requireIdentity(await headers());
  if (
    identity instanceof Response ||
    identity.kind !== 'person' ||
    requireTeamRole(identity, ['admin', 'member']) instanceof Response
  )
    return (
      <main>
        <h1>Team sign-in required</h1>
        <p>Open Studio with your team’s Grok Build account.</p>
      </main>
    );
  return <Studio />;
}
