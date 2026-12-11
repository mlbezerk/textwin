import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../context';
import { auditLog, registrations } from '../db/schema';
import { html, page, type Safe, when } from '../web/html';

const COOKIE = 'tw_admin';
const HOURS = 8;

type Registration = typeof registrations.$inferSelect;

const header = html`<header class="top">
  <a href="/admin" class="brand">Textwin admin</a>
  <nav>
    <a href="/privacy">Privacy notice</a>
    <form method="post" action="/admin/logout" class="inline">
      <button class="link">Sign out</button>
    </form>
  </nav>
</header>`;

/** The admin pages: register LMSs, rotate keys, handle privacy requests. */
export function adminRoutes(app: FastifyInstance, ctx: Ctx): void {
  const { config, db, crypto, keys, work } = ctx;
  const signedIn = new Map<string, number>();
  const secure = config.publicUrl.startsWith('https://');

  const isAdmin = (req: FastifyRequest) => {
    const t = req.cookies[COOKIE];
    if (!t) return false;
    const exp = signedIn.get(crypto.tokenHash(t));
    return !!exp && exp > Date.now();
  };

  const show = (reply: FastifyReply, title: string, body: Safe, status = 200) =>
    reply
      .code(status)
      .type('text/html')
      .header(
        'content-security-policy',
        "default-src 'self'; style-src 'self'; script-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
      )
      .send(page({ title, header }, body));

  /** Admin pages need the password; posts must come from this site. */
  app.addHook('preHandler', async (req, reply) => {
    // Check the route that matched, not the raw address: the router decodes
    // "/%61dmin" to "/admin", but req.url keeps the encoded text.
    const route = req.routeOptions.url ?? '';
    if (!route.startsWith('/admin')) return;
    if (!config.adminPassword)
      return reply
        .code(404)
        .type('text/plain')
        .send('The admin pages are turned off. Set ADMIN_PASSWORD to turn them on.');
    if (req.method === 'POST') {
      // Pages send no referrer, so browsers send "Origin: null"; Sec-Fetch-Site still tells.
      const site = req.headers['sec-fetch-site'];
      const from = req.headers.origin;
      if (
        (site && site !== 'same-origin' && site !== 'none') ||
        (from && from !== 'null' && from !== new URL(config.publicUrl).origin)
      )
        return reply.code(403).type('text/plain').send('Cross-site request refused.');
    }
    if (route === '/admin/login') return;
    if (!isAdmin(req)) {
      if (req.method === 'GET') return reply.redirect('/admin/login', 303);
      return reply.code(401).type('text/plain').send('Sign in first.');
    }
  });

  app.get('/admin/login', async (_req, reply) =>
    show(
      reply,
      'Sign in',
      html`<form class="card narrow" method="post" action="/admin/login">
        <h1>Textwin admin</h1>
        <label for="password">Admin password</label
        ><input
          id="password"
          name="password"
          type="password"
          autocomplete="current-password"
          required
          autofocus
        />
        <button type="submit">Sign in</button>
      </form>`,
    ),
  );

  app.post(
    '/admin/login',
    { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } },
    async (req, reply) => {
      const pw = String((req.body as { password?: string } | undefined)?.password ?? '');
      if (!crypto.same(pw, config.adminPassword!)) {
        await work.audit('admin', 'admin.login-failed', null);
        return show(
          reply,
          'Sign in',
          html`<form class="card narrow" method="post" action="/admin/login">
            <h1>Textwin admin</h1>
            <p class="alert error" role="alert">That password is not right.</p>
            <label for="password">Admin password</label
            ><input id="password" name="password" type="password" required autofocus />
            <button type="submit">Sign in</button>
          </form>`,
          401,
        );
      }
      const { token, hash } = crypto.newToken();
      signedIn.set(hash, Date.now() + HOURS * 3600_000);
      await work.audit('admin', 'admin.login', null);
      return reply
        .setCookie(COOKIE, token, {
          path: '/admin',
          httpOnly: true,
          secure,
          sameSite: 'strict',
          maxAge: HOURS * 3600,
        })
        .redirect('/admin', 303);
    },
  );

  app.post('/admin/logout', async (req, reply) => {
    const t = req.cookies[COOKIE];
    if (t) signedIn.delete(crypto.tokenHash(t));
    return reply.clearCookie(COOKIE, { path: '/admin' }).redirect('/admin/login', 303);
  });

  const toolDetails = html`<dl class="details">
    <dt>Login (OIDC initiation) URL</dt>
    <dd><code>${config.publicUrl}/lti/login</code></dd>
    <dt>Launch / redirect URL</dt>
    <dd><code>${config.publicUrl}/lti/launch</code></dd>
    <dt>Deep linking URL</dt>
    <dd><code>${config.publicUrl}/lti/launch</code></dd>
    <dt>Public key set (JWKS) URL</dt>
    <dd><code>${config.publicUrl}/lti/jwks</code></dd>
    <dt>Canvas: paste-in JSON</dt>
    <dd>
      <a href="/lti/canvas.json"><code>${config.publicUrl}/lti/canvas.json</code></a>
    </dd>
  </dl>`;

  app.get('/admin', async (req, reply) => {
    const regs = await db.select().from(registrations).orderBy(registrations.name);
    const log = await db.select().from(auditLog).orderBy(desc(auditLog.at)).limit(30);
    const regName = new Map(regs.map((r) => [r.id, r.name]));
    const q = req.query as { done?: string };
    return show(
      reply,
      'Admin',
      html`<h1>Textwin admin</h1>
        ${q.done ? html`<p class="alert ok" role="status">${q.done}</p>` : ''}
        <section class="card">
          <h2>Connected LMSs</h2>
          ${
            regs.length
              ? html`<table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Issuer</th>
                      <th>Client ID</th>
                      <th>Deployments</th>
                      <th>Keep work</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${regs.map(
                      (r) =>
                        html`<tr>
                          <td>${r.name}${r.enabled ? '' : html` <span class="tag">Off</span>`}</td>
                          <td><code>${r.issuer}</code></td>
                          <td><code>${r.clientId}</code></td>
                          <td>${r.deploymentIds.length}</td>
                          <td>${r.retentionDays} days</td>
                          <td><a href="/admin/registrations/${r.id}">Edit</a></td>
                        </tr>`,
                    )}
                  </tbody>
                </table>`
              : html`<p class="muted">
                  None yet. Set Textwin up in your LMS with the details below, then add the LMS
                  here.
                </p>`
          }
          <p><a class="button" href="/admin/registrations/new">Add an LMS</a></p>
        </section>
        <section class="card">
          <h2>Details for your LMS</h2>
          ${toolDetails}
          <p>
            <a href="https://github.com/mlbezerk/textwin/blob/main/docs/lms-setup.md"
              >Step-by-step setup for Canvas, Schoology, Moodle and Blackboard</a
            >
          </p>
        </section>
        <section class="card">
          <h2>Privacy request: delete one person’s work</h2>
          <p>
            Deletes everything a student turned in through one LMS. Use the LMS’s user ID for them
            (in Canvas, the LTI 1.3 ID; ask your LMS admin).
          </p>
          <form method="post" action="/admin/person/delete">
            <label for="reg">LMS</label
            ><select id="reg" name="registrationId" required>
              ${regs.map((r) => html`<option value="${r.id}">${r.name}</option>`)}
            </select>
            <label for="sub">LMS user ID</label
            ><input id="sub" name="sub" required maxlength="255" />
            <label class="check"
              ><input type="checkbox" name="confirm" value="yes" required /> Delete it
              permanently</label
            >
            <button class="danger" type="submit">Delete</button>
          </form>
        </section>
        <section class="card">
          <h2>Signing key</h2>
          <p>
            Textwin signs messages to your LMS with a key it made itself. Make a new one if you
            think the old one leaked; the old key keeps working for a week.
          </p>
          <form method="post" action="/admin/keys/rotate">
            <button type="submit">Make a new key</button>
          </form>
        </section>
        <section class="card">
          <h2>Recent activity</h2>
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
                <th>LMS</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              ${log.map(
                (e) =>
                  html`<tr>
                    <td>${when(e.at)}</td>
                    <td>${e.actor}</td>
                    <td>${e.action}</td>
                    <td>${e.registrationId ? (regName.get(e.registrationId) ?? 'Removed') : ''}</td>
                    <td>
                      ${Object.keys(e.detail).length ? html`<code>${JSON.stringify(e.detail)}</code>` : ''}
                    </td>
                  </tr>`,
              )}
            </tbody>
          </table>
        </section>`,
    );
  });

  const form = (r: Partial<Registration> & { id?: string }, error?: string) => {
    const list = (v?: string[]) => (v ?? []).join('\n');
    const action = r.id ? `/admin/registrations/${r.id}` : '/admin/registrations';
    return html`<p><a href="/admin">← Admin</a></p>
      <h1>${r.id ? `Edit ${r.name}` : 'Add an LMS'}</h1>
      ${error ? html`<p class="alert error" role="alert">${error}</p>` : ''}
      <form class="card" method="post" action="${action}">
        <label for="name">Name</label
        ><input
          id="name"
          name="name"
          value="${r.name ?? ''}"
          required
          maxlength="100"
          placeholder="Our Canvas"
        />
        <label for="issuer">Issuer</label
        ><input
          id="issuer"
          name="issuer"
          value="${r.issuer ?? ''}"
          required
          placeholder="https://canvas.instructure.com"
        />
        <label for="clientId">Client ID</label
        ><input id="clientId" name="clientId" value="${r.clientId ?? ''}" required />
        <label for="deploymentIds">Deployment IDs <span class="muted">(one per line)</span></label
        ><textarea id="deploymentIds" name="deploymentIds" rows="3" required>
${list(r.deploymentIds)}</textarea>
        <label for="authLoginUrl">OIDC authentication URL</label
        ><input
          id="authLoginUrl"
          name="authLoginUrl"
          value="${r.authLoginUrl ?? ''}"
          required
          placeholder="https://sso.canvaslms.com/api/lti/authorize_redirect"
        />
        <label for="authTokenUrl">Access token URL</label
        ><input
          id="authTokenUrl"
          name="authTokenUrl"
          value="${r.authTokenUrl ?? ''}"
          required
          placeholder="https://sso.canvaslms.com/login/oauth2/token"
        />
        <label for="authTokenAudience"
          >Token audience <span class="muted">(only if your LMS says so)</span></label
        ><input
          id="authTokenAudience"
          name="authTokenAudience"
          value="${r.authTokenAudience ?? ''}"
        />
        <label for="jwksUrl">Public key set (JWKS) URL</label
        ><input
          id="jwksUrl"
          name="jwksUrl"
          value="${r.jwksUrl ?? ''}"
          required
          placeholder="https://sso.canvaslms.com/api/lti/security/jwks"
        />
        <label for="frameOrigins"
          >Your LMS’s web address
          <span class="muted"
            >(where teachers and students sign in, one per line; Textwin may only be shown inside
            these)</span
          ></label
        ><textarea
          id="frameOrigins"
          name="frameOrigins"
          rows="2"
          required
          placeholder="https://yourdistrict.instructure.com"
        >
${list(r.frameOrigins)}</textarea>
        <label for="retentionDays">Delete work after (days)</label
        ><input
          id="retentionDays"
          name="retentionDays"
          type="number"
          min="1"
          max="3650"
          value="${r.retentionDays ?? 365}"
          required
        />
        <label class="check"
          ><input
            type="checkbox"
            name="enabled"
            value="yes"
            ${r.enabled === false ? '' : 'checked'}
          />
          Allow launches from this LMS</label
        >
        <button type="submit">Save</button>
      </form>
      ${
        r.id
          ? html`<form
              class="card danger"
              method="post"
              action="/admin/registrations/${r.id}/delete"
            >
              <h2>Remove this LMS</h2>
              <p>Deletes the registration and all work turned in through it.</p>
              <label class="check"
                ><input type="checkbox" name="confirm" value="yes" required /> Delete it all
                permanently</label
              ><button class="danger" type="submit">Remove</button>
            </form>`
          : ''
      }`;
  };

  const parse = (body: Record<string, string | undefined>) => {
    const lines = (v?: string) =>
      (v ?? '')
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    const url = (v: string | undefined, label: string) => {
      const s = (v ?? '').trim();
      let u: URL;
      try {
        u = new URL(s);
      } catch {
        throw new Error(`${label} must be a full web address.`);
      }
      if (u.protocol !== 'https:' && !(config.allowInsecurePlatforms && u.protocol === 'http:'))
        throw new Error(`${label} must start with https://`);
      return s;
    };
    const values = {
      name: (body.name ?? '').trim().slice(0, 100),
      issuer: (body.issuer ?? '').trim(),
      clientId: (body.clientId ?? '').trim().slice(0, 255),
      deploymentIds: lines(body.deploymentIds).slice(0, 100),
      authLoginUrl: url(body.authLoginUrl, 'The OIDC authentication URL'),
      authTokenUrl: url(body.authTokenUrl, 'The access token URL'),
      authTokenAudience: (body.authTokenAudience ?? '').trim() || null,
      jwksUrl: url(body.jwksUrl, 'The JWKS URL'),
      frameOrigins: lines(body.frameOrigins).map(
        (o) => new URL(url(o, 'The LMS web address')).origin,
      ),
      retentionDays: Math.round(Number(body.retentionDays)),
      enabled: body.enabled === 'yes',
    };
    if (!values.name || !values.issuer || !values.clientId)
      throw new Error('Fill in the name, issuer and client ID.');
    if (!values.deploymentIds.length) throw new Error('Add at least one deployment ID.');
    if (!values.frameOrigins.length) throw new Error('Add your LMS’s web address.');
    if (!(values.retentionDays >= 1 && values.retentionDays <= 3650))
      throw new Error('Keep work between 1 and 3650 days.');
    return values;
  };

  app.get('/admin/registrations/new', async (_req, reply) => show(reply, 'Add an LMS', form({})));

  app.get('/admin/registrations/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const [r] = /^[0-9a-f-]{36}$/.test(id)
      ? await db.select().from(registrations).where(eq(registrations.id, id))
      : [];
    if (!r) return show(reply, 'Not found', html`<p>No such LMS.</p>`, 404);
    return show(reply, r.name, form(r));
  });

  const save = async (req: FastifyRequest, reply: FastifyReply, id?: string) => {
    const body = (req.body ?? {}) as Record<string, string>;
    let values: ReturnType<typeof parse>;
    try {
      values = parse(body);
    } catch (err) {
      return show(
        reply,
        'Check the details',
        form(
          {
            ...(body as object),
            id,
            deploymentIds: [body.deploymentIds ?? ''],
            frameOrigins: [body.frameOrigins ?? ''],
            enabled: body.enabled === 'yes',
            retentionDays: Number(body.retentionDays) || 365,
          },
          (err as Error).message,
        ),
        400,
      );
    }
    try {
      if (id) await db.update(registrations).set(values).where(eq(registrations.id, id));
      else
        [{ id }] = (await db
          .insert(registrations)
          .values(values)
          .returning({ id: registrations.id })) as [{ id: string }];
    } catch (err) {
      if (
        (err as { cause?: { code?: string }; code?: string }).cause?.code === '23505' ||
        (err as { code?: string }).code === '23505'
      )
        return show(
          reply,
          'Check the details',
          form({ ...values, id }, 'That issuer and client ID are already registered.'),
          400,
        );
      throw err;
    }
    await work.audit(
      'admin',
      id && (req.params as { id?: string }).id ? 'registration.update' : 'registration.add',
      id!,
      { issuer: values.issuer },
    );
    return reply.redirect(`/admin?done=${encodeURIComponent(`Saved ${values.name}.`)}`, 303);
  };
  app.post('/admin/registrations', (req, reply) => save(req, reply));
  app.post('/admin/registrations/:id', (req, reply) =>
    save(req, reply, (req.params as { id: string }).id),
  );

  app.post('/admin/registrations/:id/delete', async (req, reply) => {
    const { id } = req.params as { id: string };
    if ((req.body as { confirm?: string } | undefined)?.confirm !== 'yes')
      return reply.redirect(`/admin/registrations/${id}`, 303);
    await db.delete(registrations).where(eq(registrations.id, id));
    await work.audit('admin', 'registration.remove', null, { registrationId: id });
    return reply.redirect(`/admin?done=${encodeURIComponent('Removed.')}`, 303);
  });

  app.post('/admin/keys/rotate', async (_req, reply) => {
    const kid = await keys.rotate();
    await work.audit('admin', 'keys.rotate', null, { kid });
    return reply.redirect(`/admin?done=${encodeURIComponent('Made a new signing key.')}`, 303);
  });

  app.post('/admin/person/delete', async (req, reply) => {
    const b = (req.body ?? {}) as { registrationId?: string; sub?: string; confirm?: string };
    if (b.confirm !== 'yes' || !b.registrationId || !b.sub) return reply.redirect('/admin', 303);
    const n = await work.deletePerson(b.registrationId, b.sub.trim(), 'admin');
    return reply.redirect(
      `/admin?done=${encodeURIComponent(`Deleted ${n} ${n === 1 ? 'submission' : 'submissions'}.`)}`,
      303,
    );
  });
}
