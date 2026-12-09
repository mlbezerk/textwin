import { sql } from 'drizzle-orm';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { submissions } from '../src/db/schema';
import { launch, startHarness, student, teacher, type Harness } from './support/setup';
import { makeDocx } from './support/documents';

const ESSAY =
  'Photosynthesis is the process plants use to turn light energy into chemical energy. ' +
  'Inside the chloroplast, chlorophyll absorbs sunlight and splits water molecules, releasing oxygen. ' +
  'The Calvin cycle then fixes carbon dioxide into sugars that the plant stores as starch for later use.';
const OTHER =
  'The French Revolution began in 1789 when a financial crisis and widespread hunger pushed ordinary ' +
  'people to challenge the monarchy, ending with the rise of Napoleon a decade later in Paris.';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});

const get = (url: string) => fetch(url, { redirect: 'manual' });
const submit = (
  page: string,
  fields: Record<string, string>,
  files: { name: string; data: Buffer; type: string }[] = [],
) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  for (const f of files) form.append('files', new Blob([f.data], { type: f.type }), f.name);
  return fetch(`${page}submit`, { method: 'POST', body: form, redirect: 'manual' });
};

describe('LTI 1.3 launch', () => {
  it('publishes its keys and a Canvas configuration', async () => {
    const jwks = (await (await get(`${h.tool}/lti/jwks`)).json()) as {
      keys: { kid: string; d?: string }[];
    };
    expect(jwks.keys).toHaveLength(1);
    expect(jwks.keys[0]!.d).toBeUndefined();
    const canvas = (await (await get(`${h.tool}/lti/canvas.json`)).json()) as Record<
      string,
      unknown
    >;
    expect(canvas.oidc_initiation_url).toBe(`${h.tool}/lti/login`);
  });

  it('refuses logins from unregistered LMSs and targets on other servers', async () => {
    const r = await get(`${h.tool}/lti/login?iss=https://evil.example&login_hint=x`);
    expect(r.status).toBe(403);
    const t = await get(
      `${h.tool}/lti/login?iss=${encodeURIComponent(h.lms.issuer)}&login_hint=x&target_link_uri=https://evil.example/`,
    );
    expect(t.status).toBe(400);
  });

  it('refuses a launch with the wrong nonce, an unknown deployment or a tampered token', async () => {
    expect((await launch(h, { user: teacher, type: 'resource' }, { nonce: 'wrong' })).status).toBe(
      400,
    );
    const dep = await launch(
      h,
      { user: teacher, type: 'resource' },
      {
        overrides: { 'https://purl.imsglobal.org/spec/lti/claim/deployment_id': 'other' },
      },
    );
    expect(dep.status).toBe(400);
    expect(dep.body).toContain('deployment');
    const old = await launch(
      h,
      { user: teacher, type: 'resource' },
      {
        overrides: { 'https://purl.imsglobal.org/spec/lti/claim/version': '1.1' },
      },
    );
    expect(old.status).toBe(400);
  });

  it('uses each login state once', async () => {
    const hint = h.lms.prepare({ user: teacher, type: 'resource' });
    const login = await get(
      `${h.tool}/lti/login?${new URLSearchParams({ iss: h.lms.issuer, login_hint: hint })}`,
    );
    const to = new URL(login.headers.get('location')!);
    const body = new URLSearchParams({
      id_token: await h.lms.idToken(hint, to.searchParams.get('nonce')!),
      state: to.searchParams.get('state')!,
    });
    const post = () => fetch(`${h.tool}/lti/launch`, { method: 'POST', body, redirect: 'manual' });
    expect((await post()).status).toBe(303);
    expect((await post()).status).toBe(400);
  });

  it('only lets registered LMS pages show Textwin in a frame', async () => {
    const r = await launch(h, { user: teacher, type: 'resource' });
    const page = await get(r.location!);
    expect(page.headers.get('content-security-policy')).toContain(
      `frame-ancestors 'self' ${h.lms.url}`,
    );
    const admin = await get(`${h.tool}/admin/login`);
    expect(admin.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });

  it('expires pages that are not from a launch', async () => {
    expect((await get(`${h.tool}/t/not-a-real-token/`)).status).toBe(401);
  });
});

describe('turning work in and the report', () => {
  let teacherPage: string;
  const pages: Record<string, string> = {};

  beforeAll(async () => {
    for (const s of ['student-a', 'student-b', 'student-c'])
      pages[s] = (await launch(h, { user: student(s), type: 'resource' })).location!;
    teacherPage = (await launch(h, { user: teacher, type: 'resource' })).location!;
  });

  it('shows students the submit form and a privacy notice', async () => {
    const html = await (await get(pages['student-a']!)).text();
    expect(html).toContain('Turn in your work');
    expect(html).toContain('only with your classmates');
  });

  it('asks for something before turning in', async () => {
    const r = await submit(pages['student-a']!, { text: '', link: '' });
    expect(r.status).toBe(400);
    expect(await r.text()).toContain('Add a file');
  });

  it('turns work in, reads Word files, and marks it turned in in the LMS gradebook', async () => {
    expect((await submit(pages['student-a']!, { text: ESSAY })).status).toBe(303);
    const docx = makeDocx(['My essay', ESSAY.replace('later use', 'the winter months')]);
    expect(
      (
        await submit(pages['student-b']!, {}, [
          {
            name: 'essay.docx',
            data: docx,
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          },
        ])
      ).status,
    ).toBe(303);
    expect(
      (await submit(pages['student-c']!, { text: OTHER, link: 'https://docs.example.com/d/abc' }))
        .status,
    ).toBe(303);
    expect(h.lms.scores).toHaveLength(3);
    expect(h.lms.scores[0]).toMatchObject({
      userId: 'student-a',
      activityProgress: 'Submitted',
      gradingProgress: 'PendingManual',
    });
    expect(h.lms.scores[0]!.scoreGiven).toBeUndefined();
    const page = await (await get(`${pages['student-b']!}?done=1`)).text();
    expect(page).toContain('essay.docx');
    expect(page).toContain('Your LMS shows this as turned in');
  });

  it('stores no names and keeps text encrypted', async () => {
    const dump = await h.db
      .execute(sql`select row_to_json(t)::text as j from (select * from submissions) t
      union all select row_to_json(t)::text from (select * from sessions) t
      union all select row_to_json(t)::text from (select * from assignments) t
      union all select row_to_json(t)::text from (select * from audit_log) t`);
    const all = dump.rows.map((r) => String((r as { j: string }).j)).join('\n');
    for (const name of [
      'Avery',
      'Jordan',
      'Patel',
      'Rivera',
      'chloroplast',
      'Calvin cycle',
      'essay.docx',
    ])
      expect(all).not.toContain(name);
    const rows = await h.db.select().from(submissions);
    expect(rows.every((r) => !r.textEnc || !r.textEnc.includes(' '))).toBe(true);
  });

  it('lists the matching pair for the teacher, with names from the class list', async () => {
    const html = await (await get(teacherPage)).text();
    expect(html).toContain('3 students have turned in work');
    expect(html).toContain('1 pair shares');
    expect(html).toContain('Avery Brooks');
    expect(html).toContain('Jordan Lee');
    expect(html).toMatch(/>Compare<\/a\s*>/);
    expect(h.lms.tokenRequests.some((t) => t.scope.includes('contextmembership'))).toBe(true);
  });

  it('shows the shared passages side by side', async () => {
    const html = await (await get(teacherPage)).text();
    const href = /href="(\/t\/[^"]+\/compare\?a=[^"]+)"/.exec(html)![1]!.replace(/&amp;/g, '&');
    const cmp = await (await get(`${h.tool}${href}`)).text();
    expect(cmp).toContain('<mark>');
    expect(cmp).toContain('Side by side');
  });

  it('lets the teacher open a file, but not other students', async () => {
    const [b] = await h.db
      .select()
      .from(submissions)
      .where(sql`sub = 'student-b'`);
    const file = await get(`${teacherPage}sub/${b!.id}/file/0`);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toContain('attachment');
    expect((await get(`${pages['student-a']!}sub/${b!.id}/file/0`)).status).toBe(404);
    expect((await get(`${pages['student-b']!}sub/${b!.id}/file/0`)).status).toBe(200);
    expect((await get(`${pages['student-a']!}report`)).status).toBe(403);
    expect((await get(`${pages['student-a']!}sub/${b!.id}`)).status).toBe(403);
  });

  it('opens one student’s work when the gradebook asks for it', async () => {
    const r = await launch(h, { user: teacher, type: 'resource', forUser: 'student-c' });
    const next = await get(r.location!);
    expect(next.status).toBe(303);
    const html = await (await get(`${h.tool}${next.headers.get('location')}`)).text();
    expect(html).toContain('Sam Patel');
    expect(html).toContain('https://docs.example.com/d/abc');
  });

  it('leaves out starter text the teacher gives it', async () => {
    const form = new FormData();
    form.append('text', ESSAY);
    const r = await fetch(`${teacherPage}ignore`, { method: 'POST', body: form });
    const html = await r.text();
    expect(html).toContain('Saved');
    expect(html).toContain('No pair shares enough');
  });

  it('keeps assignments apart', async () => {
    const other = (
      await launch(h, {
        user: teacher,
        type: 'resource',
        linkId: 'link-other',
        linkTitle: 'Other essay',
      })
    ).location!;
    const html = await (await get(other)).text();
    expect(html).toContain('0 students have turned in work');
  });

  it('deletes all work on an assignment when the teacher confirms', async () => {
    const no = await fetch(`${teacherPage}delete-all`, {
      method: 'POST',
      body: new URLSearchParams({}),
    });
    expect(await no.text()).toContain('Nothing was deleted');
    const yes = await fetch(`${teacherPage}delete-all`, {
      method: 'POST',
      body: new URLSearchParams({ confirm: 'yes' }),
    });
    expect(await yes.text()).toContain('Deleted 3 submissions');
  });
});

describe('deep linking', () => {
  it('returns a signed activity to the LMS', async () => {
    const r = await launch(h, { user: teacher, type: 'deeplink' });
    const form = await (await get(r.location!)).text();
    expect(form).toContain('Add a Textwin submission');
    const res = await fetch(`${r.location!}deeplink`, {
      method: 'POST',
      body: new URLSearchParams({ title: 'Lab report', points: '20' }),
    });
    const html = await res.text();
    expect(res.headers.get('content-security-policy')).toContain(`form-action 'self' ${h.lms.url}`);
    const jwt = /name="JWT" value="([^"]+)"/.exec(html)![1]!;
    const { payload } = await jwtVerify(jwt, createRemoteJWKSet(new URL(`${h.tool}/lti/jwks`)), {
      issuer: h.lms.clientId,
      audience: h.lms.issuer,
    });
    expect(payload['https://purl.imsglobal.org/spec/lti/claim/message_type']).toBe(
      'LtiDeepLinkingResponse',
    );
    expect(payload['https://purl.imsglobal.org/spec/lti-dl/claim/data']).toBe(
      'opaque-platform-data',
    );
    expect(payload['https://purl.imsglobal.org/spec/lti-dl/claim/content_items']).toEqual([
      {
        type: 'ltiResourceLink',
        title: 'Lab report',
        url: `${h.tool}/lti/launch`,
        lineItem: { scoreMaximum: 20, label: 'Lab report', resourceId: 'textwin' },
      },
    ]);
    // The launch is used up.
    expect((await get(r.location!)).status).toBe(401);
  });

  it('is for teachers only', async () => {
    const r = await launch(h, { user: student('student-a'), type: 'deeplink' });
    expect((await get(r.location!)).status).toBe(403);
  });
});
