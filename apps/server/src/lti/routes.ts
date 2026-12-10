import { randomBytes } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { Ctx } from '../context';
import { assignments, loginStates, registrations, sessions } from '../db/schema';
import { errorPage } from '../web/pages';
import { AGS_CLAIM, DL, LTI, NRPS_CLAIM, roleOf, SCOPE } from './claims';

const STATE_MS = 10 * 60 * 1000;
const STATE_COOKIE = 'tw_state';
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
const jwksFor = (url: string) => {
  let set = jwksCache.get(url);
  if (!set) {
    set = createRemoteJWKSet(new URL(url), { timeoutDuration: 10_000, cooldownDuration: 30_000 });
    jwksCache.set(url, set);
  }
  return set;
};

const str = (v: unknown, max = 1000): string | undefined =>
  typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined;

class LaunchError extends Error {}

export function ltiRoutes(app: FastifyInstance, ctx: Ctx): void {
  const { config, db, crypto, keys } = ctx;
  const launchUrl = `${config.publicUrl}/lti/launch`;

  const fail = (reply: FastifyReply, message: string, status = 400) =>
    reply.code(status).type('text/html').send(errorPage('Textwin could not open', message));

  app.get('/lti/jwks', async () => keys.jwks());
  app.get('/.well-known/jwks.json', async () => keys.jwks());

  /** Step 1: the LMS starts an OIDC login. */
  const login = async (params: Record<string, unknown>, reply: FastifyReply) => {
    const iss = str(params.iss);
    const loginHint = str(params.login_hint, 4000);
    const target = str(params.target_link_uri, 2000);
    const clientId = str(params.client_id);
    if (!iss || !loginHint) return fail(reply, 'The LMS sent an incomplete login request.');
    if (target && !target.startsWith(config.publicUrl))
      return fail(reply, 'The LMS asked to open an address that is not this Textwin server.');
    const regs = (
      await db
        .select()
        .from(registrations)
        .where(and(eq(registrations.issuer, iss), eq(registrations.enabled, true)))
    ).filter((r) => !clientId || r.clientId === clientId);
    if (regs.length !== 1)
      return fail(
        reply,
        regs.length
          ? 'More than one LMS registration matches. Ask your LMS admin to send the client ID with the login.'
          : 'This LMS is not registered with Textwin yet. Ask your Textwin admin to add it.',
        403,
      );
    const reg = regs[0]!;
    const state = randomBytes(24).toString('base64url');
    const nonce = randomBytes(24).toString('base64url');
    await db.delete(loginStates).where(lt(loginStates.createdAt, new Date(Date.now() - STATE_MS)));
    await db
      .insert(loginStates)
      .values({ stateHash: crypto.tokenHash(state), nonce, registrationId: reg.id });
    // Works when the browser allows it; the state is also checked server-side,
    // because browsers block cookies in frames more and more.
    reply.setCookie(STATE_COOKIE, state, {
      path: '/lti',
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      partitioned: true,
      maxAge: STATE_MS / 1000,
    });
    const url = new URL(reg.authLoginUrl);
    const q = {
      scope: 'openid',
      response_type: 'id_token',
      response_mode: 'form_post',
      prompt: 'none',
      client_id: reg.clientId,
      redirect_uri: launchUrl,
      login_hint: loginHint,
      state,
      nonce,
      ...(str(params.lti_message_hint, 4000)
        ? { lti_message_hint: params.lti_message_hint as string }
        : {}),
    };
    for (const [k, v] of Object.entries(q)) url.searchParams.set(k, v);
    return reply.redirect(url.toString(), 302);
  };
  app.get('/lti/login', (req, reply) => login(req.query as Record<string, unknown>, reply));
  app.post('/lti/login', (req, reply) => login((req.body ?? {}) as Record<string, unknown>, reply));

  /** Step 2: the LMS posts the signed launch. */
  app.post('/lti/launch', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const idToken = str(body.id_token, 20_000);
    const state = str(body.state, 200);
    if (!idToken || !state) return fail(reply, 'The LMS sent an incomplete launch.');
    try {
      const [row] = await db
        .delete(loginStates)
        .where(eq(loginStates.stateHash, crypto.tokenHash(state)))
        .returning();
      if (!row || row.createdAt.getTime() < Date.now() - STATE_MS)
        throw new LaunchError(
          'This launch has expired or was already used. Open it again from your LMS.',
        );
      const cookie = req.cookies[STATE_COOKIE];
      if (cookie && cookie !== state)
        throw new LaunchError('This launch belongs to another login.');
      reply.clearCookie(STATE_COOKIE, {
        path: '/lti',
        secure: true,
        sameSite: 'none',
        partitioned: true,
      });

      const [reg] = await db
        .select()
        .from(registrations)
        .where(eq(registrations.id, row.registrationId))
        .limit(1);
      if (!reg || !reg.enabled) throw new LaunchError('This LMS is no longer registered.');

      let claims: JWTPayload & Record<string, unknown>;
      try {
        ({ payload: claims } = await jwtVerify(idToken, jwksFor(reg.jwksUrl), {
          issuer: reg.issuer,
          audience: reg.clientId,
          algorithms: ['RS256'],
          clockTolerance: 60,
          maxTokenAge: '10m',
        }));
      } catch (err) {
        req.log.warn({ err: (err as Error).message }, 'launch token rejected');
        throw new LaunchError('The launch could not be verified with the LMS’s keys.');
      }
      if (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== reg.clientId)
        throw new LaunchError('The launch was meant for another tool.');
      if (claims.nonce !== row.nonce)
        throw new LaunchError('The launch could not be matched to its login.');
      if (claims[`${LTI}version`] !== '1.3.0') throw new LaunchError('Textwin needs LTI 1.3.');
      const deploymentId = str(claims[`${LTI}deployment_id`], 255);
      if (!deploymentId || !reg.deploymentIds.includes(deploymentId))
        throw new LaunchError(
          `This deployment of Textwin (ID ${deploymentId ?? 'missing'}) is not registered. Ask your Textwin admin to add it.`,
        );
      const sub = str(claims.sub, 255);
      if (!sub)
        throw new LaunchError(
          'Textwin needs to know who is launching it. Anonymous launches are not supported.',
        );

      const messageType = claims[`${LTI}message_type`];
      const role = roleOf(claims[`${LTI}roles`]);
      const context = claims[`${LTI}context`] as { id?: unknown } | undefined;
      const contextId = str(context?.id, 255) ?? null;
      const { token, hash } = crypto.newToken();
      const expiresAt = new Date(Date.now() + config.sessionHours * 3600 * 1000);
      const nrps = claims[NRPS_CLAIM] as { context_memberships_url?: unknown } | undefined;
      const base = {
        tokenHash: hash,
        registrationId: reg.id,
        deploymentId,
        sub,
        role,
        contextId,
        nrpsUrl: str(nrps?.context_memberships_url, 2000) ?? null,
        expiresAt,
      };

      if (messageType === 'LtiDeepLinkingRequest') {
        const s = claims[`${DL}deep_linking_settings`] as Record<string, unknown> | undefined;
        const returnUrl = str(s?.deep_link_return_url, 2000);
        if (!returnUrl)
          throw new LaunchError('The LMS did not say where to return the new activity.');
        await db.insert(sessions).values({
          ...base,
          messageType: 'deeplink',
          deepLink: {
            returnUrl,
            data: str(s?.data, 4000),
            acceptTypes: Array.isArray(s?.accept_types) ? (s.accept_types as string[]) : [],
            acceptLineItem: s?.accept_lineitem !== false,
          },
        });
      } else if (messageType === 'LtiResourceLinkRequest') {
        const link = claims[`${LTI}resource_link`] as { id?: unknown; title?: unknown } | undefined;
        const linkId = str(link?.id, 255);
        if (!linkId || !contextId)
          throw new LaunchError('Open Textwin from an assignment in a course.');
        const title = str(link?.title, 300) ?? 'Assignment';
        const [assignment] = await db
          .insert(assignments)
          .values({
            registrationId: reg.id,
            deploymentId,
            contextId,
            resourceLinkId: linkId,
            title,
          })
          .onConflictDoUpdate({
            target: [
              assignments.registrationId,
              assignments.deploymentId,
              assignments.contextId,
              assignments.resourceLinkId,
            ],
            set: { title, lastActivityAt: new Date() },
          })
          .returning();
        const ags = claims[AGS_CLAIM] as { lineitem?: unknown; scope?: unknown } | undefined;
        const forUser = claims[`${LTI}for_user`] as { user_id?: unknown } | undefined;
        await db.insert(sessions).values({
          ...base,
          messageType: 'resource',
          assignmentId: assignment!.id,
          ags: ags
            ? {
                lineitem: str(ags.lineitem, 2000),
                scope: Array.isArray(ags.scope) ? (ags.scope as string[]) : [],
              }
            : null,
          forSub: role === 'teacher' ? (str(forUser?.user_id, 255) ?? null) : null,
        });
      } else {
        throw new LaunchError('Textwin does not handle this kind of launch.');
      }
      return reply.redirect(`/t/${token}/`, 303);
    } catch (err) {
      if (err instanceof LaunchError) return fail(reply, err.message);
      throw err;
    }
  });

  /** Paste-in configuration for a Canvas developer key (LTI key, "Paste JSON"). */
  app.get('/lti/canvas.json', async () => ({
    title: 'Textwin',
    description:
      'Free, open-source similarity check. Compares submissions within one assignment, on your own server.',
    oidc_initiation_url: `${config.publicUrl}/lti/login`,
    target_link_uri: launchUrl,
    public_jwk_url: `${config.publicUrl}/lti/jwks`,
    scopes: [SCOPE.lineitem, SCOPE.score, SCOPE.members],
    extensions: [
      {
        platform: 'canvas.instructure.com',
        domain: new URL(config.publicUrl).host,
        // Names (no emails) so teachers see who matched; Textwin never stores them.
        privacy_level: 'name_only',
        settings: {
          placements: [
            {
              placement: 'assignment_selection',
              message_type: 'LtiDeepLinkingRequest',
              target_link_uri: launchUrl,
            },
            {
              placement: 'link_selection',
              message_type: 'LtiDeepLinkingRequest',
              target_link_uri: launchUrl,
            },
          ],
        },
      },
    ],
    custom_fields: {},
  }));
}
