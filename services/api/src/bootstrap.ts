import { eq } from 'drizzle-orm';
import type { Db } from './db';
import { organizations, users } from './db/schema';
import { generateCredential, hashPassword } from './security/password';

export const INTERNAL_ORG_NAME = 'SpaceCrafter';

export async function ensureInternalOrg(db: Db) {
  const [existing] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.kind, 'internal'))
    .limit(1);
  if (existing) return existing;
  const [created] = await db
    .insert(organizations)
    .values({ name: INTERNAL_ORG_NAME, kind: 'internal' })
    .returning();
  return created!;
}

/** Creates the first admin seat. Returns the password only when one was generated. */
export async function ensureBootstrapAdmin(
  db: Db,
  email: string,
  password?: string,
): Promise<{ created: boolean; generatedPassword?: string }> {
  const org = await ensureInternalOrg(db);
  const normalized = email.trim().toLowerCase();
  const [existing] = await db.select().from(users).where(eq(users.email, normalized)).limit(1);
  if (existing) return { created: false };
  const generated = password ? undefined : generateCredential();
  await db.insert(users).values({
    email: normalized,
    name: 'Administrator',
    role: 'admin',
    orgId: org.id,
    passwordHash: await hashPassword(password ?? generated!),
    mustChangePassword: true,
    maxDevices: 5,
  });
  return { created: true, generatedPassword: generated };
}
