import { desc, eq } from 'drizzle-orm';
import { DEFAULT_KB_CATALOG, type KbCatalogData, type KbSnapshotDto } from '@spc/shared';
import type { Db } from '../db';
import { kbSnapshots } from '../db/schema';

function toSnapshotDto(row: typeof kbSnapshots.$inferSelect): KbSnapshotDto {
  return {
    version: row.version,
    notes: row.notes,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
    catalog: row.catalog,
  };
}

export async function getActiveKb(db: Db): Promise<KbSnapshotDto> {
  const [latest] = await db.select().from(kbSnapshots).orderBy(desc(kbSnapshots.version)).limit(1);
  if (latest) return toSnapshotDto(latest);

  const [seeded] = await db
    .insert(kbSnapshots)
    .values({
      version: 1,
      catalog: DEFAULT_KB_CATALOG,
      notes: 'Seeded default SpaceCrafter shop Knowledge Base ([PLACEHOLDER] machine specs)',
      updatedBy: null,
    })
    .onConflictDoNothing()
    .returning();
  if (seeded) return toSnapshotDto(seeded);

  const [fallback] = await db
    .select()
    .from(kbSnapshots)
    .orderBy(desc(kbSnapshots.version))
    .limit(1);
  return toSnapshotDto(fallback!);
}

export async function listKbHistory(db: Db): Promise<Omit<KbSnapshotDto, 'catalog'>[]> {
  await getActiveKb(db);
  const rows = await db
    .select({
      version: kbSnapshots.version,
      notes: kbSnapshots.notes,
      updatedBy: kbSnapshots.updatedBy,
      updatedAt: kbSnapshots.updatedAt,
    })
    .from(kbSnapshots)
    .orderBy(desc(kbSnapshots.version))
    .limit(25);
  return rows.map((r) => ({
    version: r.version,
    notes: r.notes,
    updatedBy: r.updatedBy,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function saveKbVersion(
  db: Db,
  catalog: KbCatalogData,
  userId: string,
  notes?: string,
): Promise<KbSnapshotDto> {
  const current = await getActiveKb(db);
  const nextVersion = current.version + 1;
  const [created] = await db
    .insert(kbSnapshots)
    .values({
      version: nextVersion,
      catalog,
      notes: notes?.trim() || `Updated Knowledge Base v${nextVersion}`,
      updatedBy: userId,
    })
    .returning();
  return toSnapshotDto(created!);
}

export async function getKbVersion(db: Db, version: number): Promise<KbSnapshotDto | null> {
  const [row] = await db
    .select()
    .from(kbSnapshots)
    .where(eq(kbSnapshots.version, version))
    .limit(1);
  return row ? toSnapshotDto(row) : null;
}
