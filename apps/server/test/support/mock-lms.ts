import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import {
  exportJWK,
  generateKeyPair,
  jwtVerify,
  createRemoteJWKSet,
  SignJWT,
  type CryptoKey,
} from 'jose';

/**
 * A small stand-in for an LMS (an LTI 1.3 platform), for tests and for
 * screenshots. It signs launches, answers token requests, records scores
 * and serves a class list. It is not modelled on any real LMS's look.
 */

export interface Person {
  sub: string;
  name: string;
  role: 'teacher' | 'student';
}

export interface LaunchSpec {
  user: Person;
  type: 'resource' | 'deeplink';
  courseId?: string;
  courseTitle?: string;
  linkId?: string;
  linkTitle?: string;
  forUser?: string;
}

export interface MockLms {
  url: string;
  issuer: string;
  clientId: string;
  deploymentId: string;
  people: Person[];
  scores: Record<string, unknown>[];
  deepLinks: Record<string, unknown>[];
  tokenRequests: { scope: string }[];
  /** Registers a launch and returns the login hint that names it. */
  prepare(spec: LaunchSpec): string;
  /** The signed id_token the LMS would post for that login. */
  idToken(hint: string, nonce: string, overrides?: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
}

const LTI = 'https://purl.imsglobal.org/spec/lti/claim/';

const read = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let s = '';
    req.on('data', (c: Buffer) => (s += c.toString()));
    req.on('end', () => resolve(s));
  });

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export async function startMockLms(opts: {
  toolUrl: string;
  port?: number;
  people?: Person[];
}): Promise<MockLms> {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  const kid = 'mock-lms-key';
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
  const launches = new Map<string, LaunchSpec>();
  const people: Person[] = opts.people ?? [
    { sub: 'teacher-1', name: 'Ms. Rivera', role: 'teacher' },
    { sub: 'student-a', name: 'Avery Brooks', role: 'student' },
    { sub: 'student-b', name: 'Jordan Lee', role: 'student' },
    { sub: 'student-c', name: 'Sam Patel', role: 'student' },
  ];
  const toolJwks = createRemoteJWKSet(new URL(`${opts.toolUrl}/lti/jwks`));

  let url = '';
  const lms: MockLms = {
    url: '',
    issuer: '',
    clientId: 'textwin-client',
    deploymentId: 'deployment-1',
    people,
    scores: [],
    deepLinks: [],
    tokenRequests: [],
    prepare(spec) {
      const hint = randomUUID();
      launches.set(hint, spec);
      return hint;
    },
    async idToken(hint, nonce, overrides = {}) {
      const spec = launches.get(hint);
      if (!spec) throw new Error('Unknown login hint');
      const course = spec.courseId ?? 'course-bio-101';
      const roles =
        spec.user.role === 'teacher'
          ? ['http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor']
          : ['http://purl.imsglobal.org/vocab/lis/v2/membership#Learner'];
      const claims: Record<string, unknown> = {
        nonce,
        sub: spec.user.sub,
        name: spec.user.name,
        [`${LTI}version`]: '1.3.0',
        [`${LTI}deployment_id`]: lms.deploymentId,
        [`${LTI}roles`]: roles,
        [`${LTI}context`]: { id: course, title: spec.courseTitle ?? 'Biology 101' },
        'https://purl.imsglobal.org/spec/lti-nrps/claim/namesroleservice': {
          context_memberships_url: `${url}/courses/${course}/memberships`,
          service_versions: ['2.0'],
        },
      };
      if (spec.type === 'deeplink') {
        claims[`${LTI}message_type`] = 'LtiDeepLinkingRequest';
        claims['https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings'] = {
          deep_link_return_url: `${url}/deep-link-return`,
          accept_types: ['ltiResourceLink'],
          accept_presentation_document_targets: ['iframe', 'window'],
          accept_lineitem: true,
          data: 'opaque-platform-data',
        };
      } else {
        const link = spec.linkId ?? 'link-essay-1';
        claims[`${LTI}message_type`] = 'LtiResourceLinkRequest';
        claims[`${LTI}target_link_uri`] = `${opts.toolUrl}/lti/launch`;
        claims[`${LTI}resource_link`] = {
          id: link,
          title: spec.linkTitle ?? 'Photosynthesis essay',
        };
        claims['https://purl.imsglobal.org/spec/lti-ags/claim/endpoint'] = {
          scope: [
            'https://purl.imsglobal.org/spec/lti-ags/scope/lineitem',
            'https://purl.imsglobal.org/spec/lti-ags/scope/score',
          ],
          lineitem: `${url}/courses/${course}/lineitems/${link}`,
        };
        if (spec.forUser) claims[`${LTI}for_user`] = { user_id: spec.forUser };
      }
      return new SignJWT({ ...claims, ...overrides })
        .setProtectedHeader({ alg: 'RS256', kid })
        .setIssuer(lms.issuer)
        .setAudience(lms.clientId)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey as CryptoKey);
    },
    close: () => new Promise((r) => server.close(() => r())),
  };

  const server: Server = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', url);
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, { 'content-type': type });
      res.end(body);
    };
    try {
      if (u.pathname === '/jwks')
        return send(200, 'application/json', JSON.stringify({ keys: [jwk] }));

      if (u.pathname === '/authorize') {
        const q = Object.fromEntries(u.searchParams);
        if (q.client_id !== lms.clientId || q.redirect_uri !== `${opts.toolUrl}/lti/launch`)
          return send(400, 'text/plain', 'Bad authorize request');
        const token = await lms.idToken(q.login_hint!, q.nonce!);
        return send(
          200,
          'text/html',
          `<!doctype html><form id="f" method="post" action="${esc(q.redirect_uri)}"><input type="hidden" name="id_token" value="${esc(token)}"><input type="hidden" name="state" value="${esc(q.state!)}"></form><script>document.getElementById('f').submit()</script>`,
        );
      }

      if (u.pathname === '/token' && req.method === 'POST') {
        const body = new URLSearchParams(await read(req));
        await jwtVerify(body.get('client_assertion') ?? '', toolJwks, {
          issuer: lms.clientId,
          subject: lms.clientId,
          audience: `${url}/token`,
        });
        lms.tokenRequests.push({ scope: body.get('scope') ?? '' });
        return send(
          200,
          'application/json',
          JSON.stringify({
            access_token: `tok-${randomUUID()}`,
            token_type: 'Bearer',
            expires_in: 3600,
            scope: body.get('scope'),
          }),
        );
      }

      const scores = /^\/courses\/[^/]+\/lineitems\/[^/]+\/scores$/.exec(u.pathname);
      if (scores && req.method === 'POST') {
        if (!req.headers.authorization?.startsWith('Bearer tok-'))
          return send(401, 'text/plain', 'no');
        lms.scores.push(JSON.parse(await read(req)) as Record<string, unknown>);
        return send(200, 'application/json', '{}');
      }

      if (/^\/courses\/[^/]+\/memberships$/.test(u.pathname)) {
        if (!req.headers.authorization?.startsWith('Bearer tok-'))
          return send(401, 'text/plain', 'no');
        return send(
          200,
          'application/vnd.ims.lti-nrps.v2.membershipcontainer+json',
          JSON.stringify({
            id: u.toString(),
            members: people.map((p) => ({
              user_id: p.sub,
              name: p.name,
              status: 'Active',
              roles: [
                p.role === 'teacher'
                  ? 'http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor'
                  : 'http://purl.imsglobal.org/vocab/lis/v2/membership#Learner',
              ],
            })),
          }),
        );
      }

      if (u.pathname === '/deep-link-return' && req.method === 'POST') {
        const jwt = new URLSearchParams(await read(req)).get('JWT') ?? '';
        const { payload } = await jwtVerify(jwt, toolJwks, {
          issuer: lms.clientId,
          audience: lms.issuer,
        });
        lms.deepLinks.push(payload);
        const items = payload['https://purl.imsglobal.org/spec/lti-dl/claim/content_items'] as {
          title?: string;
          lineItem?: { scoreMaximum?: number };
        }[];
        return send(
          200,
          'text/html',
          `<!doctype html><link rel="stylesheet" href="/lms.css"><div class="lms-added"><h1>Added to your course</h1><p>${esc(items[0]?.title ?? '')}${items[0]?.lineItem ? ` · ${items[0].lineItem.scoreMaximum} points` : ''}</p></div>`,
        );
      }

      // A simple course page around the tool's frame, for trying it in a browser.
      if (u.pathname === '/' || u.pathname === '/open') {
        const as = u.searchParams.get('as') ?? 'teacher-1';
        const type = (u.searchParams.get('type') ?? 'resource') as 'resource' | 'deeplink';
        const person = people.find((p) => p.sub === as) ?? people[0]!;
        const hint = lms.prepare({
          user: person,
          type,
          linkId: u.searchParams.get('link') ?? undefined,
          linkTitle: u.searchParams.get('title') ?? undefined,
          forUser: u.searchParams.get('for') ?? undefined,
        });
        const login = `${opts.toolUrl}/lti/login?${new URLSearchParams({ iss: lms.issuer, login_hint: hint, target_link_uri: `${opts.toolUrl}/lti/launch`, client_id: lms.clientId, lti_deployment_id: lms.deploymentId })}`;
        return send(
          200,
          'text/html',
          `<!doctype html><html><head><title>Sample LMS</title><link rel="stylesheet" href="/lms.css"></head><body><header class="lms-top">Sample LMS <span>Biology 101</span><span class="who">${esc(person.name)}</span></header><div class="lms-body"><nav class="lms-nav"><a>Home</a><a class="on">Assignments</a><a>Grades</a></nav><section class="lms-main"><h1 class="lms-title">${esc(u.searchParams.get('title') ?? (type === 'deeplink' ? 'New assignment: choose a tool' : 'Photosynthesis essay'))}</h1><iframe class="lms-frame" src="${esc(login)}" title="Textwin"></iframe></section></div></body></html>`,
        );
      }
      if (u.pathname === '/lms.css')
        return send(
          200,
          'text/css',
          `body{margin:0;font-family:system-ui,sans-serif;background:#eef0f3;color:#222}.lms-top{background:#4b3a6b;color:#fff;padding:10px 18px;font-weight:700;display:flex;gap:18px}.lms-top span{font-weight:400;opacity:.85}.lms-top .who{margin-left:auto}.lms-body{display:flex}.lms-nav{width:170px;padding:14px;display:flex;flex-direction:column;gap:8px}.lms-nav a{color:#4b3a6b;padding:6px 10px;border-radius:6px}.lms-nav a.on{background:#ddd5ec;font-weight:600}.lms-main{flex:1;padding:8px 18px 18px}.lms-title{font-size:1.2rem;margin:6px 0 10px}.lms-frame{width:100%;height:calc(100vh - 110px);border:1px solid #cfd3da;border-radius:6px;background:#fff}.lms-added{font-family:system-ui;padding:24px}@media(max-width:700px){.lms-nav{display:none}.lms-main{padding:6px}}`,
        );
      return send(404, 'text/plain', 'Not found');
    } catch (err) {
      return send(400, 'text/plain', (err as Error).message);
    }
  });

  await new Promise<void>((r) => server.listen(opts.port ?? 0, '127.0.0.1', () => r()));
  const addr = server.address();
  url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  lms.url = url;
  lms.issuer = url;
  return lms;
}
