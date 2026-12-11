import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assignments, auditLog, registrations, submissions } from '../src/db/schema';
import { ADMIN_PASSWORD, launch, startHarness, student, type Harness } from './support/setup';

const TEXT =
  'Mitochondria are the powerhouse of the cell and they turn food into energy that the cell can use every single day.';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});

const turnIn = async (sub: string, link = 'link-1') => {
  const page = (await launch(h, { user: student(sub), type: 'resource', linkId: link })).location!;
  const form = new FormData();
  form.append('text', TEXT);
  expect(
    (await fetch(`${page}submit`, { method: 'POST', body: form, redirect: 'manual' })).status,
  ).toBe(303);
};

describe('retention and deletion', () => {
  it('deletes work past the retention period, and empty old assignments', async () => {
    await turnIn('student-a');
    await turnIn('student-b');
    await h.db.update(registrations).set({ retentionDays: 30 });
    await h.db.execute(
      sql`update submissions set created_at = now() - interval '31 days' where sub = 'student-a'`,
    );
    expect(await h.ctx.work.applyRetention()).toBe(1);
    expect((await h.db.select().from(submissions)).map((s) => s.sub)).toEqual(['student-b']);
    await h.db.execute(sql`update submissions set created_at = now() - interval '31 days'`);
    await h.db.execute(sql`update assignments set last_activity_at = now() - interval '31 days'`);
    await h.ctx.work.applyRetention();
    expect(await h.db.select().from(assignments)).toHaveLength(0);
    expect((await h.db.select().from(auditLog)).some((e) => e.action === 'retention.delete')).toBe(
      true,
    );
  });

  it('deletes everything one person turned in', async () => {
    await turnIn('student-a', 'l1');
    await turnIn('student-a', 'l2');
    await turnIn('student-b', 'l2');
    expect(await h.ctx.work.deletePerson(h.registrationId, 'student-a', 'admin')).toBe(2);
    expect((await h.db.select().from(submissions)).map((s) => s.sub)).toEqual(['student-b']);
  });
});

describe('admin pages', () => {
  const post = (path: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(`${h.tool}${path}`, {
      method: 'POST',
      body: new URLSearchParams(body),
      redirect: 'manual',
      headers,
    });

  it('need the password', async () => {
    expect((await fetch(`${h.tool}/admin`, { redirect: 'manual' })).headers.get('location')).toBe(
      '/admin/login',
    );
    expect((await post('/admin/login', { password: 'nope' })).status).toBe(401);
  });

  it('need the password even when the address is percent-encoded', async () => {
    // The router decodes "/%61dmin" to "/admin"; the password check must too.
    const page = await fetch(`${h.tool}/%61dmin`, { redirect: 'manual' });
    expect(page.headers.get('location')).toBe('/admin/login');
    const edit = await post(`/%61dmin/registrations/${h.registrationId}`, {
      name: 'changed',
      jwksUrl: 'https://attacker.example/jwks',
    });
    expect(edit.status).toBe(401);
    const [reg] = await h.db
      .select()
      .from(registrations)
      .where(sql`id = ${h.registrationId}`);
    expect(reg!.jwksUrl).not.toContain('attacker');
    expect((await post('/%61dmin/keys/rotate', {})).status).toBe(401);
  });

  it('refuse cross-site posts', async () => {
    expect(
      (await post('/admin/login', { password: ADMIN_PASSWORD }, { origin: 'https://evil.example' }))
        .status,
    ).toBe(403);
  });

  it('register an LMS, checking the details', async () => {
    const login = await post('/admin/login', { password: ADMIN_PASSWORD });
    expect(login.status).toBe(303);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const base = {
      name: 'District Canvas',
      issuer: 'https://canvas.instructure.com',
      clientId: '10000000000123',
      deploymentIds: '1:abc\n2:def',
      authLoginUrl: 'https://sso.canvaslms.com/api/lti/authorize_redirect',
      authTokenUrl: 'https://sso.canvaslms.com/login/oauth2/token',
      jwksUrl: 'https://sso.canvaslms.com/api/lti/security/jwks',
      frameOrigins: 'https://district.instructure.com/courses',
      retentionDays: '180',
      enabled: 'yes',
    };
    const bad = await post('/admin/registrations', { ...base, jwksUrl: 'not a url' }, { cookie });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain('The JWKS URL must be a full web address');
    expect((await post('/admin/registrations', base, { cookie })).status).toBe(303);
    const [reg] = await h.db
      .select()
      .from(registrations)
      .where(sql`client_id = '10000000000123'`);
    expect(reg).toMatchObject({
      deploymentIds: ['1:abc', '2:def'],
      frameOrigins: ['https://district.instructure.com'],
      retentionDays: 180,
    });
    const dup = await post('/admin/registrations', base, { cookie });
    expect(await dup.text()).toContain('already registered');
    const page = await (await fetch(`${h.tool}/admin`, { headers: { cookie } })).text();
    expect(page).toContain('District Canvas');
    expect(page).toContain('/lti/jwks');
  });

  it('rotate the signing key and keep the old one published', async () => {
    const login = await post('/admin/login', { password: ADMIN_PASSWORD });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const before = ((await (await fetch(`${h.tool}/lti/jwks`)).json()) as { keys: unknown[] }).keys
      .length;
    expect((await post('/admin/keys/rotate', {}, { cookie })).status).toBe(303);
    const after = ((await (await fetch(`${h.tool}/lti/jwks`)).json()) as { keys: unknown[] }).keys
      .length;
    expect(after).toBe(before + 1);
  });
});
