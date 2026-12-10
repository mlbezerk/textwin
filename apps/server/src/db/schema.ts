import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const now = () => timestamp({ withTimezone: true }).notNull().defaultNow();

/** An LMS (platform) that may launch Textwin. Added by the admin. */
export const registrations = pgTable(
  'registrations',
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    issuer: text().notNull(),
    clientId: text().notNull(),
    authLoginUrl: text().notNull(),
    authTokenUrl: text().notNull(),
    /** Some platforms want a different `aud` in the token request than the token URL. */
    authTokenAudience: text(),
    jwksUrl: text().notNull(),
    deploymentIds: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Extra web addresses allowed to show Textwin in a frame, besides the issuer's. */
    frameOrigins: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Submissions are deleted this many days after they were made. */
    retentionDays: integer().notNull().default(365),
    enabled: boolean().notNull().default(true),
    createdAt: now(),
  },
  (t) => [uniqueIndex('registrations_issuer_client').on(t.issuer, t.clientId)],
);

/** Textwin's own signing keys. Private keys are encrypted. */
export const toolKeys = pgTable('tool_keys', {
  kid: text().primaryKey(),
  privateEnc: text().notNull(),
  publicJwk: jsonb().$type<Record<string, unknown>>().notNull(),
  createdAt: now(),
  /** When it stopped signing. It stays published for a while so platforms can still check old tokens. */
  retiredAt: timestamp({ withTimezone: true }),
});

/** OIDC login in progress: one row per login, used once, valid for 10 minutes. */
export const loginStates = pgTable('login_states', {
  stateHash: text().primaryKey(),
  nonce: text().notNull(),
  registrationId: uuid()
    .notNull()
    .references(() => registrations.id, { onDelete: 'cascade' }),
  createdAt: now(),
});

export interface AgsClaim {
  lineitem?: string;
  lineitems?: string;
  scope: string[];
}
export interface DeepLinkSettings {
  returnUrl: string;
  data?: string;
  acceptTypes: string[];
  acceptLineItem?: boolean;
}

/** A launch. The browser holds the token (in the address); only its hash is kept here. */
export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text().primaryKey(),
    registrationId: uuid()
      .notNull()
      .references(() => registrations.id, { onDelete: 'cascade' }),
    deploymentId: text().notNull(),
    /** The LMS's opaque ID for the person. Textwin keeps no names or emails. */
    sub: text().notNull(),
    role: text().$type<'teacher' | 'student' | 'other'>().notNull(),
    messageType: text().$type<'resource' | 'deeplink'>().notNull(),
    contextId: text(),
    assignmentId: uuid().references(() => assignments.id, { onDelete: 'cascade' }),
    ags: jsonb().$type<AgsClaim>(),
    nrpsUrl: text(),
    deepLink: jsonb().$type<DeepLinkSettings>(),
    /** Set when a teacher opens one student's work from the LMS gradebook. */
    forSub: text(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index('sessions_expires').on(t.expiresAt)],
);

/** One LMS assignment (an LTI resource link) that uses Textwin. */
export const assignments = pgTable(
  'assignments',
  {
    id: uuid().primaryKey().defaultRandom(),
    registrationId: uuid()
      .notNull()
      .references(() => registrations.id, { onDelete: 'cascade' }),
    deploymentId: text().notNull(),
    contextId: text().notNull(),
    resourceLinkId: text().notNull(),
    title: text().notNull().default('Assignment'),
    /** Shingle hashes of starter text the teacher wants ignored (the text itself is not kept). */
    ignoreHashes: integer()
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    /** Tags of files the teacher handed out, whose copies don't count. */
    templateFiles: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: now(),
    lastActivityAt: now(),
  },
  (t) => [
    uniqueIndex('assignments_link').on(
      t.registrationId,
      t.deploymentId,
      t.contextId,
      t.resourceLinkId,
    ),
  ],
);

export interface StoredFile {
  nameEnc: string;
  size: number;
  mime: string;
  hash: string;
  status: 'read' | 'unsupported' | 'unreadable';
  /** Present when the original is kept for the teacher. */
  blobId?: string;
}

/** A student's turned-in work. Every attempt is kept; the latest one is compared. */
export const submissions = pgTable(
  'submissions',
  {
    id: uuid().primaryKey().defaultRandom(),
    assignmentId: uuid()
      .notNull()
      .references(() => assignments.id, { onDelete: 'cascade' }),
    sub: text().notNull(),
    attempt: integer().notNull(),
    textEnc: text(),
    linkEnc: text(),
    wordCount: integer().notNull(),
    hashes: integer().array().notNull(),
    textHash: text(),
    urlHash: text(),
    files: jsonb().$type<StoredFile[]>().notNull(),
    version: integer().notNull(),
    /** Whether the LMS gradebook was told about it: sent, failed or none (no gradebook column). */
    gradebook: text().$type<'sent' | 'failed' | 'none'>().notNull().default('none'),
    createdAt: now(),
  },
  (t) => [
    uniqueIndex('submissions_attempt').on(t.assignmentId, t.sub, t.attempt),
    index('submissions_created').on(t.createdAt),
  ],
);

/** Original files, encrypted, for teachers to open. Deleted with their submission. */
export const fileBlobs = pgTable('file_blobs', {
  id: uuid().primaryKey().defaultRandom(),
  submissionId: uuid()
    .notNull()
    .references(() => submissions.id, { onDelete: 'cascade' }),
  data: bytea().notNull(),
});

/** What admins and teachers changed. Holds no student work and no names. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid().primaryKey().defaultRandom(),
    at: now(),
    actor: text().notNull(),
    action: text().notNull(),
    registrationId: uuid(),
    detail: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [index('audit_at').on(t.at)],
);
