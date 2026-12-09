import type { Multipart } from '@fastify/multipart';
import { and, eq, gt } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ReportPair } from '@textwin/engine';
import type { Ctx } from '../context';
import { assignments, registrations, sessions } from '../db/schema';
import { DL, LTI, SCOPE } from '../lti/claims';
import { UserError, type Assignment, type Submission, type Upload } from '../work';
import { html, page, percent, type Safe, when } from './html';
import { errorPage } from './pages';

type Session = typeof sessions.$inferSelect;
type Registration = typeof registrations.$inferSelect;
interface Loaded {
  token: string;
  session: Session;
  reg: Registration;
  assignment: Assignment | null;
}

const origin = (u: string) => {
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
};

/** Pages that open inside the LMS. The token in the address is the launch. */
export function toolRoutes(app: FastifyInstance, ctx: Ctx): void {
  const { config, db, crypto, services, work } = ctx;
  const nameCache = new Map<string, { at: number; names: Map<string, string> }>();

  async function load(req: FastifyRequest, reply: FastifyReply): Promise<Loaded | null> {
    const token = (req.params as { token: string }).token;
    const [row] = await db
      .select()
      .from(sessions)
      .innerJoin(registrations, eq(registrations.id, sessions.registrationId))
      .where(
        and(eq(sessions.tokenHash, crypto.tokenHash(token)), gt(sessions.expiresAt, new Date())),
      )
      .limit(1);
    if (!row || !row.registrations.enabled) {
      reply
        .code(401)
        .type('text/html')
        .send(errorPage('This page has expired', 'Open the assignment again from your LMS.'));
      return null;
    }
    const { sessions: session, registrations: reg } = row;
    const ancestors = [reg.issuer, reg.authLoginUrl, ...reg.frameOrigins]
      .map(origin)
      .filter((o): o is string => !!o);
    const forms = session.deepLink ? origin(session.deepLink.returnUrl) : null;
    reply.header(
      'content-security-policy',
      `default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; ` +
        `form-action 'self'${forms ? ` ${forms}` : ''}; frame-ancestors 'self' ${[...new Set(ancestors)].join(' ')}`,
    );
    let assignment: Assignment | null = null;
    if (session.assignmentId) {
      [assignment = null] = await db
        .select()
        .from(assignments)
        .where(eq(assignments.id, session.assignmentId))
        .limit(1);
    }
    return { token, session, reg, assignment };
  }

  const send = (reply: FastifyReply, title: string, body: Safe, status = 200) =>
    reply
      .code(status)
      .type('text/html')
      .send(page({ title, framed: true }, body));

  const deny = (reply: FastifyReply) =>
    reply
      .code(403)
      .type('text/html')
      .send(errorPage('Not available', 'This page is for the teachers of this course.'));

  /** Names from the LMS class list, held in memory for ten minutes. */
  async function namer(l: Loaded): Promise<(sub: string) => string> {
    let names = new Map<string, string>();
    if (l.session.nrpsUrl) {
      const key = `${l.reg.id}|${l.session.contextId}`;
      const hit = nameCache.get(key);
      if (hit && hit.at > Date.now() - 10 * 60_000) names = hit.names;
      else {
        try {
          names = await services.names(l.reg, l.session.nrpsUrl);
          nameCache.set(key, { at: Date.now(), names });
          if (nameCache.size > 500) nameCache.delete(nameCache.keys().next().value!);
        } catch (err) {
          app.log.warn({ err: (err as Error).message }, 'class list unavailable');
        }
      }
    }
    return (sub) => names.get(sub) ?? `Student ${crypto.pseudonym(l.reg.id, sub)}`;
  }

  async function readMultipart(req: FastifyRequest) {
    const fields: Record<string, string> = {};
    const files: Upload[] = [];
    try {
      for await (const part of req.parts() as AsyncIterableIterator<Multipart>) {
        if (part.type === 'file') {
          const data = await part.toBuffer();
          if (data.length) files.push({ name: part.filename || 'file', mime: part.mimetype, data });
        } else if (typeof part.value === 'string') fields[part.fieldname] = part.value;
      }
    } catch (err) {
      const code = (err as { code?: string }).code ?? '';
      if (code === 'FST_REQ_FILE_TOO_LARGE')
        throw new UserError(`Each file must be ${config.maxUploadMb} MB or smaller.`);
      if (code === 'FST_FILES_LIMIT')
        throw new UserError(`Turn in at most ${config.maxFiles} files at a time.`);
      if (code.startsWith('FST_')) throw new UserError('The upload could not be read. Try again.');
      throw err;
    }
    return { fields, files };
  }

  // ---------- Entry ----------

  app.get('/t/:token/', async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const { session } = l;
    if (session.messageType === 'deeplink') {
      if (session.role !== 'teacher') return deny(reply);
      return send(reply, 'Add Textwin', deepLinkForm(l.token));
    }
    if (!l.assignment)
      return send(reply, 'Not found', html`<p>This assignment is no longer in Textwin.</p>`, 404);
    if (session.role === 'teacher') {
      if (session.forSub) {
        const [latest] = await work.attempts(l.assignment.id, session.forSub);
        if (latest) return reply.redirect(`/t/${l.token}/sub/${latest.id}`, 303);
      }
      return reportPage(l, reply);
    }
    if (session.role === 'student')
      return studentPage(l, reply, req.query as Record<string, string>);
    return send(
      reply,
      'Nothing to show',
      html`<div class="card"><p>Textwin is for the teachers and students of this course.</p></div>`,
    );
  });

  // ---------- Students ----------

  async function studentPage(
    l: Loaded,
    reply: FastifyReply,
    q: Record<string, string>,
    error?: string,
  ) {
    const a = l.assignment!;
    const attempts = await work.attempts(a.id, l.session.sub);
    const last = attempts[0];
    const accept = '.pdf,.docx,.docm,.pptx,.odt,.odp,.rtf,.txt,.md,.html,.htm';
    return send(
      reply,
      a.title,
      html`<h1>${a.title}</h1>
        ${error ? html`<p class="alert error" role="alert">${error}</p>` : ''}
        ${q.done ? html`<p class="alert ok" role="status">Turned in. You can turn in again until your teacher's deadline; your teacher sees your latest work.</p>` : ''}
        <p class="notice">
          Textwin compares your work only with your classmates’ work on this assignment, to help
          your teacher spot shared passages. Nothing is sent outside your school.
          <a href="/privacy" target="_blank" rel="noopener">What’s kept</a>
        </p>
        ${
          last
            ? html`<section class="card">
                <h2>Your work</h2>
                <p>
                  Turned in
                  ${when(last.createdAt)}${attempts.length > 1 ? ` (attempt ${last.attempt})` : ''}.
                </p>
                <ul class="plain">
                  ${last.files.map(
                    (f, i) =>
                      html`<li>
                        ${f.blobId ? html`<a href="/t/${l.token}/sub/${last.id}/file/${i}">${work.fileName(f)}</a>` : work.fileName(f)}${f.status !== 'read' ? html` <span class="muted">(no text could be read; an identical copy would still be noticed)</span>` : ''}
                      </li>`,
                  )}
                  ${last.linkEnc ? html`<li>Link: ${work.link(last)}</li>` : ''}
                  <li class="muted">${last.wordCount} words</li>
                </ul>
                ${last.gradebook === 'sent' ? html`<p class="muted">Your LMS shows this as turned in.</p>` : last.gradebook === 'failed' ? html`<p class="alert warn">Textwin has your work, but couldn’t mark it as turned in in your LMS. Let your teacher know.</p>` : ''}
              </section>`
            : ''
        }
        <form
          class="card"
          method="post"
          action="/t/${l.token}/submit"
          enctype="multipart/form-data"
        >
          <h2>${last ? 'Turn in again' : 'Turn in your work'}</h2>
          <label for="files"
            >Files
            <span class="muted"
              >(PDF, Word, PowerPoint, OpenDocument, RTF or text; up to ${config.maxFiles},
              ${config.maxUploadMb} MB each)</span
            ></label
          >
          <input id="files" name="files" type="file" multiple accept="${accept}" />
          <label for="text">Or type or paste your work</label>
          <textarea id="text" name="text" rows="8"></textarea>
          <label for="link"
            >Or a link <span class="muted">(for example, a shared document)</span></label
          >
          <input id="link" name="link" type="url" placeholder="https://" />
          <button type="submit">Turn in</button>
        </form>`,
      error ? 400 : 200,
    );
  }

  app.post('/t/:token/submit', async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    if (l.session.role !== 'student' || !l.assignment) return deny(reply);
    let saved: Submission;
    try {
      const { fields, files } = await readMultipart(req);
      saved = await work.submit(l.assignment, l.session.sub, {
        text: fields.text,
        link: fields.link,
        files,
      });
    } catch (err) {
      if (err instanceof UserError) return studentPage(l, reply, {}, err.message);
      throw err;
    }
    const lineitem = l.session.ags?.lineitem;
    if (lineitem && l.session.ags?.scope.includes(SCOPE.score)) {
      try {
        await services.markSubmitted(l.reg, lineitem, l.session.sub, saved.createdAt);
        await work.setGradebook(saved.id, 'sent');
      } catch (err) {
        req.log.warn({ err: (err as Error).message }, 'gradebook update failed');
        await work.setGradebook(saved.id, 'failed');
      }
    }
    return reply.redirect(`/t/${l.token}/?done=1`, 303);
  });

  // ---------- Teachers ----------

  const matchText = (p: ReportPair, nameA: string, nameB: string): Safe[] => {
    const out: Safe[] = [];
    if (p.identicalFiles.length) out.push(html`<span class="tag high">Identical file</span>`);
    if (p.sameText) out.push(html`<span class="tag high">Identical text</span>`);
    if (p.sameLink) out.push(html`<span class="tag high">Same link</span>`);
    if (p.aInB || p.bInA)
      out.push(
        html`<span class="muted"
          >${percent(p.aInB)} of ${nameA}’s text is in ${nameB}’s; ${percent(p.bInA)} the other
          way</span
        >`,
      );
    return out;
  };

  const bar = (score: number, level: string) =>
    html`<span class="bar ${level}" title="${percent(score)}"
      ><span style="width:${Math.round(score * 100)}%"></span
    ></span>`;

  async function reportPage(l: Loaded, reply: FastifyReply, notice?: string) {
    const a = l.assignment!;
    const { rows, pairs, best } = await work.report(a);
    const name = await namer(l);
    const bySub = new Map(rows.map((r) => [r.id, r]));
    const who = (id: string) => name(bySub.get(id)!.sub);
    const sorted = [...rows].sort((x, y) => who(x.id).localeCompare(who(y.id)));
    return send(
      reply,
      `${a.title}: similarity`,
      html`<h1>${a.title}</h1>
        ${notice ? html`<p class="alert ok" role="status">${notice}</p>` : ''}
        <p class="lead">
          ${rows.length} ${rows.length === 1 ? 'student has' : 'students have'} turned in work.
          ${pairs.length ? `${pairs.length} ${pairs.length === 1 ? 'pair shares' : 'pairs share'} enough to look at.` : rows.length > 1 ? 'No pair shares enough to look at.' : ''}
        </p>
        <p class="muted">
          A match is a reason to look closer, never a verdict. Text most of the class shares (like a
          worksheet) is left out automatically once six or more students have turned in work.
        </p>
        ${
          pairs.length
            ? html`<table class="report">
                <thead>
                  <tr>
                    <th>Students</th>
                    <th>Match</th>
                    <th>What matched</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${pairs.map(
                    (p) =>
                      html`<tr>
                        <td>${who(p.a)}<br />${who(p.b)}</td>
                        <td class="score">${bar(p.score, p.level)} ${percent(p.score)}</td>
                        <td>${matchText(p, who(p.a), who(p.b))}</td>
                        <td>
                          <a class="button small" href="/t/${l.token}/compare?a=${p.a}&amp;b=${p.b}"
                            >Compare</a
                          >
                        </td>
                      </tr>`,
                  )}
                </tbody>
              </table>`
            : ''
        }
        <h2>Everyone who turned in work</h2>
        ${
          rows.length
            ? html`<table>
                <thead>
                  <tr>
                    <th>Student</th>
                    <th>Turned in</th>
                    <th>Words</th>
                    <th>Closest match</th>
                  </tr>
                </thead>
                <tbody>
                  ${sorted.map((r) => {
                    const b = best.get(r.id);
                    return html`<tr>
                      <td><a href="/t/${l.token}/sub/${r.id}">${who(r.id)}</a></td>
                      <td>
                        ${when(r.createdAt)}${r.attempt > 1 ? html` <span class="muted">(attempt ${r.attempt})</span>` : ''}
                      </td>
                      <td>${r.wordCount}</td>
                      <td>
                        ${b ? html`${bar(b.score, b.level)} ${percent(b.score)} with ${who(b.with)}` : html`<span class="muted">None</span>`}
                      </td>
                    </tr>`;
                  })}
                </tbody>
              </table>`
            : html`<p class="muted">Nobody has turned in work yet.</p>`
        }
        <details class="card">
          <summary>Leave out starter text or handouts</summary>
          <p>
            Paste text you gave students (questions, a template) or upload the handout. Textwin
            keeps only its fingerprints, and copies of the handout file won’t count as matches.
          </p>
          <p class="muted">
            Now left out: ${a.ignoreHashes.length} passages, ${a.templateFiles.length} files.
          </p>
          <form method="post" action="/t/${l.token}/ignore" enctype="multipart/form-data">
            <label for="ignore-text">Starter text</label
            ><textarea id="ignore-text" name="text" rows="5"></textarea>
            <label for="ignore-files">Handout files</label
            ><input id="ignore-files" name="files" type="file" multiple />
            <label class="check"
              ><input type="checkbox" name="replace" value="yes" /> Replace what is left out now
              (otherwise add to it)</label
            >
            <button type="submit">Save</button>
          </form>
        </details>
        <details class="card danger">
          <summary>Delete all work on this assignment</summary>
          <p>
            Deletes every submission and file turned in to Textwin for this assignment. Grades in
            your LMS are not changed. This can’t be undone.
          </p>
          <form method="post" action="/t/${l.token}/delete-all">
            <label class="check"
              ><input type="checkbox" name="confirm" value="yes" required /> I understand this
              deletes the work permanently</label
            >
            <button type="submit" class="danger">Delete all work</button>
          </form>
        </details>`,
    );
  }

  const teacher = async (req: FastifyRequest, reply: FastifyReply) => {
    const l = await load(req, reply);
    if (!l) return null;
    if (l.session.role !== 'teacher' || !l.assignment) {
      deny(reply);
      return null;
    }
    return l;
  };

  app.get('/t/:token/report', async (req, reply) => {
    const l = await teacher(req, reply);
    if (l) return reportPage(l, reply);
  });

  app.get('/t/:token/compare', async (req, reply) => {
    const l = await teacher(req, reply);
    if (!l) return;
    const q = req.query as { a?: string; b?: string };
    const uuid = /^[0-9a-f-]{36}$/;
    const c =
      q.a && q.b && uuid.test(q.a) && uuid.test(q.b)
        ? await work.compare(l.assignment!, q.a, q.b)
        : null;
    if (!c) return send(reply, 'Not found', html`<p>Those submissions can’t be compared.</p>`, 404);
    const name = await namer(l);
    const side = (s: typeof c.a) =>
      html`<section class="side">
        <h2>${name(s.row.sub)}</h2>
        <p class="muted">
          ${s.matchedWords} of ${s.words} words shared
          (${percent(s.words ? s.matchedWords / s.words : 0)}) ·
          <a href="/t/${l.token}/sub/${s.row.id}">Open work</a>
        </p>
        <div class="text">
          ${s.segments.map((g) => (g.match ? html`<mark>${g.text}</mark>` : g.text))}${s.words ? '' : html`<span class="muted">No text to show. Matches may be identical files or links.</span>`}
        </div>
      </section>`;
    return send(
      reply,
      'Compare',
      html`<p><a href="/t/${l.token}/report">← Back to the report</a></p>
        <h1>Side by side</h1>
        <p class="muted">
          Highlighted passages appear in both. Left-out starter text is not highlighted.
        </p>
        <div class="compare">${side(c.a)}${side(c.b)}</div>`,
    );
  });

  app.get('/t/:token/sub/:id', async (req, reply) => {
    const l = await teacher(req, reply);
    if (!l) return;
    const { id } = req.params as { id: string };
    const s = /^[0-9a-f-]{36}$/.test(id) ? await work.submission(l.assignment!.id, id) : undefined;
    if (!s) return send(reply, 'Not found', html`<p>That submission isn’t here.</p>`, 404);
    const name = await namer(l);
    const { rows, pairs } = await work.report(l.assignment!);
    const bySub = new Map(rows.map((r) => [r.id, r]));
    const mine = pairs.filter((p) => p.a === s.id || p.b === s.id);
    const link = work.link(s);
    const text = work.text(s);
    const isLatest = bySub.has(s.id);
    return send(
      reply,
      name(s.sub),
      html`<p><a href="/t/${l.token}/report">← Back to the report</a></p>
        <h1>${name(s.sub)}</h1>
        <p class="muted">
          Turned in ${when(s.createdAt)} · attempt ${s.attempt} · ${s.wordCount}
          words${isLatest ? '' : ' · an older attempt'}
        </p>
        ${
          mine.length
            ? html`<section class="card">
                <h2>Matches</h2>
                <ul class="plain">
                  ${mine.map((p) => {
                    const other = p.a === s.id ? p.b : p.a;
                    return html`<li>
                      ${bar(p.score, p.level)} ${percent(p.score)} with
                      ${name(bySub.get(other)!.sub)} ·
                      <a href="/t/${l.token}/compare?a=${s.id}&amp;b=${other}">Compare</a>
                    </li>`;
                  })}
                </ul>
              </section>`
            : html`<p class="muted">No matches with classmates.</p>`
        }
        ${
          s.files.length
            ? html`<section class="card">
                <h2>Files</h2>
                <ul class="plain">
                  ${s.files.map((f, i) => html`<li>${f.blobId ? html`<a href="/t/${l.token}/sub/${s.id}/file/${i}">${work.fileName(f)}</a>` : work.fileName(f)} <span class="muted">${Math.ceil(f.size / 1024)} KB${f.status !== 'read' ? ' · no text could be read' : ''}</span></li>`)}
                </ul>
              </section>`
            : ''
        }
        ${
          link
            ? html`<section class="card">
                <h2>Link</h2>
                <p class="break">${link}</p>
                <p class="muted">Copy the address to open it; Textwin doesn't follow links.</p>
              </section>`
            : ''
        }
        ${
          text
            ? html`<section class="card">
                <h2>Text</h2>
                <div class="text">${text}</div>
              </section>`
            : ''
        }`,
    );
  });

  app.get('/t/:token/sub/:id/file/:n', async (req, reply) => {
    const l = await load(req, reply);
    if (!l || !l.assignment) return;
    const { id, n } = req.params as { id: string; n: string };
    const s = /^[0-9a-f-]{36}$/.test(id) ? await work.submission(l.assignment.id, id) : undefined;
    const allowed =
      s &&
      (l.session.role === 'teacher' || (l.session.role === 'student' && s.sub === l.session.sub));
    const file = allowed ? await work.file(s, Number(n)) : null;
    if (!file) return reply.code(404).type('text/plain').send('Not found');
    const safeName = file.name.replace(/[^\w.\- ]+/g, '_');
    return reply
      .type('application/octet-stream')
      .header(
        'content-disposition',
        `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      )
      .header('cache-control', 'no-store')
      .send(file.data);
  });

  app.post('/t/:token/ignore', async (req, reply) => {
    const l = await teacher(req, reply);
    if (!l) return;
    try {
      const { fields, files } = await readMultipart(req);
      await work.setIgnored(l.assignment!, fields.text ?? '', files, fields.replace === 'yes');
      await work.audit('teacher', 'assignment.ignore', l.reg.id, {
        assignmentId: l.assignment!.id,
      });
    } catch (err) {
      if (err instanceof UserError) return reportPage(l, reply, err.message);
      throw err;
    }
    const [fresh] = await db.select().from(assignments).where(eq(assignments.id, l.assignment!.id));
    return reportPage(
      { ...l, assignment: fresh! },
      reply,
      'Saved. The report now leaves that out.',
    );
  });

  app.post('/t/:token/delete-all', async (req, reply) => {
    const l = await teacher(req, reply);
    if (!l) return;
    if ((req.body as { confirm?: string } | undefined)?.confirm !== 'yes')
      return reportPage(l, reply, 'Nothing was deleted: tick the box to confirm.');
    const n = await work.deleteAll(l.assignment!, 'teacher');
    return reportPage(l, reply, `Deleted ${n} ${n === 1 ? 'submission' : 'submissions'}.`);
  });

  // ---------- Deep linking: a teacher adds Textwin to an assignment ----------

  function deepLinkForm(token: string): Safe {
    return html`<h1>Add a Textwin submission</h1>
      <p>
        Students will turn in their work through Textwin, and you’ll see which submissions share
        passages, files or links.
      </p>
      <form class="card" method="post" action="/t/${token}/deeplink">
        <label for="title">Title</label
        ><input id="title" name="title" value="Turn in your work" maxlength="200" required />
        <label for="points">Points <span class="muted">(leave empty if not graded)</span></label
        ><input
          id="points"
          name="points"
          type="number"
          min="0"
          max="10000"
          step="any"
          value="100"
        />
        <button type="submit">Add</button>
      </form>`;
  }

  app.post('/t/:token/deeplink', async (req, reply) => {
    const l = await load(req, reply);
    if (!l) return;
    const dl = l.session.deepLink;
    if (l.session.role !== 'teacher' || !dl) return deny(reply);
    const body = (req.body ?? {}) as { title?: string; points?: string };
    const title = (body.title ?? '').trim().slice(0, 200) || 'Turn in your work';
    const points = body.points ? Number(body.points) : NaN;
    const item: Record<string, unknown> = {
      type: 'ltiResourceLink',
      title,
      url: `${config.publicUrl}/lti/launch`,
    };
    if (Number.isFinite(points) && points >= 0 && dl.acceptLineItem !== false)
      item.lineItem = { scoreMaximum: points, label: title, resourceId: 'textwin' };
    const jwt = await ctx.keys.sign({
      iss: l.reg.clientId,
      aud: l.reg.issuer,
      nonce: crypto.newToken().token,
      [`${LTI}deployment_id`]: l.session.deploymentId,
      [`${LTI}message_type`]: 'LtiDeepLinkingResponse',
      [`${LTI}version`]: '1.3.0',
      [`${DL}content_items`]: [item],
      ...(dl.data ? { [`${DL}data`]: dl.data } : {}),
    });
    await db.delete(sessions).where(eq(sessions.tokenHash, l.session.tokenHash));
    await work.audit('teacher', 'deeplink.added', l.reg.id, { contextId: l.session.contextId });
    return send(
      reply,
      'Adding',
      html`<form id="return" method="post" action="${dl.returnUrl}">
          <input type="hidden" name="JWT" value="${jwt}" />
          <p>Adding to your course…</p>
          <noscript><button type="submit">Continue</button></noscript>
        </form>
        <script src="/static/autosubmit.js"></script>`,
    );
  });
}
