import {
  bestMatches,
  buildReport,
  extractTextIsolated,
  FINGERPRINT_VERSION,
  fingerprintText,
  ignoredHashes,
  MAX_TEXT_CHARS,
  normalizeUrl,
  overlapSegments,
  textHashes,
  tidy,
  type ReportEntry,
} from '@textwin/engine';
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { Config } from './config';
import type { Crypto } from './crypto';
import type { Db } from './db';
import {
  assignments,
  auditLog,
  fileBlobs,
  registrations,
  submissions,
  type StoredFile,
} from './db/schema';

export type Assignment = typeof assignments.$inferSelect;
export type Submission = typeof submissions.$inferSelect;

export interface Upload {
  name: string;
  mime: string;
  data: Buffer;
}

export class UserError extends Error {}

const MAX_LINK = 2000;

/** Turning work in, and the teacher's report. */
export class Work {
  constructor(
    private readonly db: Db,
    private readonly crypto: Crypto,
    private readonly config: Config,
  ) {}

  /** Stores a new attempt: text and files are read on this server, encrypted and fingerprinted. */
  async submit(
    assignment: Assignment,
    sub: string,
    input: { text?: string; link?: string; files: Upload[] },
  ): Promise<Submission> {
    const text = (input.text ?? '').trim();
    const link = (input.link ?? '').trim();
    if (!text && !link && !input.files.length)
      throw new UserError('Add a file, some text or a link before turning it in.');
    if (link) {
      let ok = false;
      try {
        const u = new URL(link);
        ok = (u.protocol === 'https:' || u.protocol === 'http:') && link.length <= MAX_LINK;
      } catch {
        ok = false;
      }
      if (!ok) throw new UserError('The link must be a full web address starting with https://');
    }

    const parts: string[] = text ? [text] : [];
    const files: (StoredFile & { data: Buffer })[] = [];
    for (const f of input.files) {
      const out = await extractTextIsolated(f.data, f.name, f.mime);
      if (out.text) parts.push(out.text);
      files.push({
        nameEnc: this.crypto.encrypt(f.name.slice(0, 200)),
        size: f.data.length,
        mime: f.mime.slice(0, 100),
        hash: this.crypto.tag(f.data),
        status: out.text !== null ? 'read' : out.reason,
        data: f.data,
      });
    }
    const all = tidy(parts.join('\n\n')).slice(0, MAX_TEXT_CHARS);
    const print = fingerprintText(all, this.crypto);

    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${assignment.id + sub}))`);
      const [last] = await tx
        .select({ attempt: submissions.attempt })
        .from(submissions)
        .where(and(eq(submissions.assignmentId, assignment.id), eq(submissions.sub, sub)))
        .orderBy(desc(submissions.attempt))
        .limit(1);
      const [row] = await tx
        .insert(submissions)
        .values({
          assignmentId: assignment.id,
          sub,
          attempt: (last?.attempt ?? 0) + 1,
          textEnc: all ? this.crypto.encrypt(all) : null,
          linkEnc: link ? this.crypto.encrypt(link) : null,
          wordCount: print.wordCount,
          hashes: print.hashes,
          textHash: print.textHash,
          urlHash: link ? this.crypto.tag(normalizeUrl(link)) : null,
          files: files.map(({ data: _data, ...f }) => f),
          version: FINGERPRINT_VERSION,
        })
        .returning();
      if (this.config.keepFiles && files.length) {
        const stored: StoredFile[] = [];
        for (const { data, ...f } of files) {
          const [blob] = await tx
            .insert(fileBlobs)
            .values({ submissionId: row!.id, data: this.crypto.encryptBytes(data) })
            .returning({ id: fileBlobs.id });
          stored.push({ ...f, blobId: blob!.id });
        }
        await tx.update(submissions).set({ files: stored }).where(eq(submissions.id, row!.id));
        row!.files = stored;
      }
      await tx
        .update(assignments)
        .set({ lastActivityAt: new Date() })
        .where(eq(assignments.id, assignment.id));
      return row!;
    });
  }

  async setGradebook(id: string, status: 'sent' | 'failed'): Promise<void> {
    await this.db.update(submissions).set({ gradebook: status }).where(eq(submissions.id, id));
  }

  /** A student's own attempts, newest first. */
  async attempts(assignmentId: string, sub: string): Promise<Submission[]> {
    return this.db
      .select()
      .from(submissions)
      .where(and(eq(submissions.assignmentId, assignmentId), eq(submissions.sub, sub)))
      .orderBy(desc(submissions.attempt));
  }

  /** Every student's latest attempt. */
  async latest(assignmentId: string): Promise<Submission[]> {
    const rows = await this.db
      .selectDistinctOn([submissions.sub])
      .from(submissions)
      .where(eq(submissions.assignmentId, assignmentId))
      .orderBy(submissions.sub, desc(submissions.attempt));
    return rows;
  }

  private entries(rows: Submission[]): ReportEntry[] {
    return rows.map((r) => ({
      id: r.id,
      hashes: r.hashes,
      textHash: r.textHash,
      urlHash: r.urlHash,
      files: r.files.map((f, index) => ({ index, hash: f.hash, status: f.status })),
    }));
  }

  /** The report: every pair of latest submissions that share enough. */
  async report(assignment: Assignment) {
    const rows = await this.latest(assignment.id);
    const pairs = buildReport(this.entries(rows), {
      ignore: assignment.ignoreHashes,
      templateFiles: assignment.templateFiles,
    });
    return { rows, pairs, best: bestMatches(pairs) };
  }

  fileName(f: StoredFile): string {
    return this.crypto.decrypt(f.nameEnc);
  }

  text(s: Submission): string {
    return s.textEnc ? this.crypto.decrypt(s.textEnc) : '';
  }

  link(s: Submission): string | null {
    return s.linkEnc ? this.crypto.decrypt(s.linkEnc) : null;
  }

  /** Two latest submissions side by side, shared passages marked. */
  async compare(assignment: Assignment, a: string, b: string) {
    const rows = await this.latest(assignment.id);
    const ra = rows.find((r) => r.id === a);
    const rb = rows.find((r) => r.id === b);
    if (!ra || !rb || a === b) return null;
    const ignore = ignoredHashes(this.entries(rows), assignment.ignoreHashes);
    const ta = this.text(ra);
    const tb = this.text(rb);
    return {
      a: { row: ra, ...overlapSegments(ta, tb, this.crypto.shingle, ignore) },
      b: { row: rb, ...overlapSegments(tb, ta, this.crypto.shingle, ignore) },
    };
  }

  async submission(assignmentId: string, id: string): Promise<Submission | undefined> {
    const [row] = await this.db
      .select()
      .from(submissions)
      .where(and(eq(submissions.id, id), eq(submissions.assignmentId, assignmentId)))
      .limit(1);
    return row;
  }

  async file(submission: Submission, index: number) {
    const f = submission.files[index];
    if (!f?.blobId) return null;
    const [blob] = await this.db
      .select()
      .from(fileBlobs)
      .where(and(eq(fileBlobs.id, f.blobId), eq(fileBlobs.submissionId, submission.id)))
      .limit(1);
    if (!blob) return null;
    return { name: this.fileName(f), mime: f.mime, data: this.crypto.decryptBytes(blob.data) };
  }

  /** Starter text and handout files the teacher wants left out. Only hashes are kept. */
  async setIgnored(assignment: Assignment, text: string, files: Upload[], replace: boolean) {
    const hashes = new Set(replace ? [] : assignment.ignoreHashes);
    const templates = new Set(replace ? [] : assignment.templateFiles);
    const parts = [text];
    for (const f of files) {
      templates.add(this.crypto.tag(f.data));
      const out = await extractTextIsolated(f.data, f.name, f.mime);
      if (out.text) parts.push(out.text);
    }
    for (const h of textHashes(tidy(parts.join('\n\n')), this.crypto)) hashes.add(h);
    await this.db
      .update(assignments)
      .set({ ignoreHashes: [...hashes], templateFiles: [...templates] })
      .where(eq(assignments.id, assignment.id));
  }

  /** Deletes every submission on one assignment. */
  async deleteAll(assignment: Assignment, actor: string): Promise<number> {
    const gone = await this.db
      .delete(submissions)
      .where(eq(submissions.assignmentId, assignment.id))
      .returning({ id: submissions.id });
    await this.audit(actor, 'assignment.delete-submissions', assignment.registrationId, {
      assignmentId: assignment.id,
      count: gone.length,
    });
    return gone.length;
  }

  /** Deletes everything one person turned in, through one LMS (a privacy request). */
  async deletePerson(registrationId: string, sub: string, actor: string): Promise<number> {
    const ids = this.db
      .select({ id: assignments.id })
      .from(assignments)
      .where(eq(assignments.registrationId, registrationId));
    const gone = await this.db
      .delete(submissions)
      .where(and(eq(submissions.sub, sub), inArray(submissions.assignmentId, ids)))
      .returning({ id: submissions.id });
    await this.audit(actor, 'person.delete', registrationId, { count: gone.length });
    return gone.length;
  }

  /** Deletes submissions older than each LMS's retention period, and empty old assignments. */
  async applyRetention(): Promise<number> {
    const regs = await this.db.select().from(registrations);
    let total = 0;
    for (const r of regs) {
      const cutoff = new Date(Date.now() - r.retentionDays * 24 * 3600 * 1000);
      const ids = this.db
        .select({ id: assignments.id })
        .from(assignments)
        .where(eq(assignments.registrationId, r.id));
      const gone = await this.db
        .delete(submissions)
        .where(and(inArray(submissions.assignmentId, ids), lt(submissions.createdAt, cutoff)))
        .returning({ id: submissions.id });
      await this.db
        .delete(assignments)
        .where(
          and(
            eq(assignments.registrationId, r.id),
            lt(assignments.lastActivityAt, cutoff),
            sql`not exists (select 1 from submissions s where s.assignment_id = ${assignments.id})`,
          ),
        );
      if (gone.length) {
        total += gone.length;
        await this.audit('system', 'retention.delete', r.id, { count: gone.length });
      }
    }
    return total;
  }

  async audit(
    actor: string,
    action: string,
    registrationId: string | null,
    detail: Record<string, unknown> = {},
  ): Promise<void> {
    await this.db.insert(auditLog).values({ actor, action, registrationId, detail });
  }
}
