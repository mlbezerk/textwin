import type { Config } from '../config';
import type { ToolKeys } from '../keys';
import type { schema } from '../db';
import { SCOPE } from './claims';

type Registration = typeof schema.registrations.$inferSelect;

/** Calls Textwin makes to the LMS: access tokens, gradebook status, class list names. */
export class PlatformServices {
  private tokens = new Map<string, { token: string; expires: number }>();

  constructor(
    private readonly config: Config,
    private readonly keys: ToolKeys,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private async accessToken(reg: Registration, scopes: string[]): Promise<string> {
    const key = `${reg.id} ${scopes.join(' ')}`;
    const cached = this.tokens.get(key);
    if (cached && cached.expires > Date.now() + 30_000) return cached.token;
    const assertion = await this.keys.sign({
      iss: reg.clientId,
      sub: reg.clientId,
      aud: reg.authTokenAudience || reg.authTokenUrl,
    });
    const res = await this.fetcher(reg.authTokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: assertion,
        scope: scopes.join(' '),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`The LMS refused an access token (${res.status}).`);
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error('The LMS sent no access token.');
    this.tokens.set(key, {
      token: body.access_token,
      expires: Date.now() + (body.expires_in ?? 3600) * 1000,
    });
    return body.access_token;
  }

  /**
   * Tells the LMS gradebook that a student turned work in, with no score, so
   * the teacher sees it waiting to be graded.
   */
  async markSubmitted(reg: Registration, lineitem: string, sub: string, at: Date): Promise<void> {
    const token = await this.accessToken(reg, [SCOPE.score]);
    const url = new URL(lineitem);
    url.pathname = url.pathname.replace(/\/?$/, '/scores');
    const res = await this.fetcher(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/vnd.ims.lis.v1.score+json',
      },
      body: JSON.stringify({
        userId: sub,
        activityProgress: 'Submitted',
        gradingProgress: 'PendingManual',
        timestamp: at.toISOString(),
        // Canvas: show this as a new submission, opening Textwin from SpeedGrader.
        'https://canvas.instructure.com/lti/submission': {
          new_submission: true,
          submission_type: 'basic_lti_launch',
          submission_data: `${this.config.publicUrl}/lti/launch`,
          submitted_at: at.toISOString(),
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`The LMS gradebook refused the update (${res.status}).`);
  }

  /**
   * Names of the people in a course, by LMS user ID, from the class list
   * service. They are shown to the teacher and never stored.
   */
  async names(reg: Registration, url: string): Promise<Map<string, string>> {
    const token = await this.accessToken(reg, [SCOPE.members]);
    const out = new Map<string, string>();
    let next: string | null = url;
    for (let pages = 0; next && pages < 20; pages++) {
      const res: Response = await this.fetcher(next, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.ims.lti-nrps.v2.membershipcontainer+json',
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`The LMS refused the class list (${res.status}).`);
      const body = (await res.json()) as {
        members?: { user_id?: string; name?: string; given_name?: string; family_name?: string }[];
      };
      for (const m of body.members ?? []) {
        const name = m.name || [m.given_name, m.family_name].filter(Boolean).join(' ');
        if (m.user_id && name) out.set(m.user_id, name);
      }
      next = /<([^>]+)>;\s*rel="?next"?/.exec(res.headers.get('link') ?? '')?.[1] ?? null;
    }
    return out;
  }
}
