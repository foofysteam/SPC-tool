import type { CadMetadata, CadOp, PersistedDrawing } from '@spc/shared';
import { relations } from 'drizzle-orm';
import {
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { AssetKind, AssetMetadata, ConceptDto, DfmReport, KbCatalogData } from '@spc/shared';

export const organizations = pgTable('organizations', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['internal', 'client'] }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  mustChangePassword: boolean('must_change_password').notNull().default(true),
  role: text('role', { enum: ['admin', 'designer', 'client'] }).notNull(),
  orgId: uuid('org_id').references(() => organizations.id),
  disabled: boolean('disabled').notNull().default(false),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  maxDevices: integer('max_devices').notNull().default(2),
  failedLogins: integer('failed_logins').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
});

export const projects = pgTable('projects', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  orgId: uuid('org_id')
    .notNull()
    .references(() => organizations.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const projectMembers = pgTable(
  'project_members',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

/** One row per device login. The refresh token rotates in place; only hashes are stored. */
export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  deviceId: text('device_id').notNull(),
  deviceName: text('device_name'),
  currentTokenHash: text('current_token_hash').notNull().unique(),
  previousTokenHash: text('previous_token_hash'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedReason: text('revoked_reason'),
});

export const auditLog = pgTable('audit_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  actorId: uuid('actor_id'),
  action: text('action').notNull(),
  targetType: text('target_type'),
  targetId: text('target_id'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const kbSnapshots = pgTable('kb_snapshots', {
  version: integer('version').primaryKey(),
  catalog: jsonb('catalog').$type<KbCatalogData>().notNull(),
  notes: text('notes'),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const assets = pgTable('assets', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  orgId: uuid('org_id')
    .notNull()
    .references(() => organizations.id),
  uploadedBy: uuid('uploaded_by')
    .notNull()
    .references(() => users.id),
  kind: text('kind').$type<AssetKind>().notNull(),
  filename: text('filename').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  storageKey: text('storage_key').notNull().unique(),
  widthPx: integer('width_px'),
  heightPx: integer('height_px'),
  status: text('status', { enum: ['pending_upload', 'ready', 'processing', 'failed'] })
    .notNull()
    .default('ready'),
  metadata: jsonb('metadata').$type<AssetMetadata | null>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const concepts = pgTable('concepts', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  orgId: uuid('org_id')
    .notNull()
    .references(() => organizations.id),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  prompt: text('prompt').notNull(),
  compiledPrompt: text('compiled_prompt').notNull(),
  negativeConstraints: text('negative_constraints').notNull(),
  provider: text('provider').$type<ConceptDto['provider']>(),
  model: text('model'),
  promptCompiler: text('prompt_compiler').notNull(),
  kbVersion: integer('kb_version').notNull(),
  status: text('status', { enum: ['completed', 'compiled_only', 'failed'] }).notNull(),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  imageAssetId: uuid('image_asset_id').references(() => assets.id, { onDelete: 'set null' }),
  dfmReport: jsonb('dfm_report').$type<DfmReport>().notNull(),
  referenceSummary: jsonb('reference_summary').$type<ConceptDto['referenceSummary']>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const usersRelations = relations(users, ({ one, many }) => ({
  org: one(organizations, { fields: [users.orgId], references: [organizations.id] }),
  sessions: many(sessions),
}));

export const cadSessions = pgTable('cad_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  sourceFilename: text('source_filename').notNull(),
  sourceSha256: text('source_sha256').notNull(),
  sourceStepKey: text('source_step_key').notNull(),
  currentStepKey: text('current_step_key').notNull(),
  currentGlbKey: text('current_glb_key').notNull(),
  ops: jsonb('ops').$type<CadOp[]>().notNull(),
  metadata: jsonb('metadata').$type<CadMetadata>().notNull(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const cadExports = pgTable('cad_exports', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id')
    .notNull()
    .references(() => cadSessions.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  format: text('format', { enum: ['dxf', 'pdf', 'svg'] }).notNull(),
  filename: text('filename').notNull(),
  projection: text('projection', { enum: ['third_angle', 'first_angle'] }).notNull(),
  sheetSize: text('sheet_size', { enum: ['A3', 'A2', 'A1', 'ANSI_C', 'ANSI_D'] }).notNull(),
  purpose: text('purpose', { enum: ['permit', 'fabrication'] }).notNull(),
  fileKey: text('file_key').notNull(),
  revisionId: text('revision_id'),
  drawing: jsonb('drawing').$type<PersistedDrawing>(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const renderJobs = pgTable('render_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id')
    .notNull()
    .references(() => cadSessions.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  computeJobId: text('compute_job_id').notNull(),
  preset: text('preset').notNull(),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  samples: integer('samples').notNull(),
  status: text('status', {
    enum: ['queued', 'running', 'completed', 'failed', 'cancelled'],
  })
    .notNull()
    .default('queued'),
  progressPct: integer('progress_pct').notNull().default(0),
  stage: text('stage').notNull().default('queued'),
  cacheHit: boolean('cache_hit').notNull().default(false),
  error: text('error'),
  imageKey: text('image_key'),
  revisionId: text('revision_id'),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
});
