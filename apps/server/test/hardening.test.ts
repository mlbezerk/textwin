import { extractTextIsolated } from '@textwin/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { startHarness, type Harness } from './support/setup';
import { makeDocx } from './support/documents';

describe('trusting proxies', () => {
  const env = { DATABASE_URL: 'postgres://x', TEXTWIN_SECRET: 's'.repeat(40) };
  it('trusts one hop on Railway and never everything', () => {
    expect(loadConfig(env).trustProxy).toBe(0);
    expect(loadConfig({ ...env, RAILWAY_PUBLIC_DOMAIN: 'x.up.railway.app' }).trustProxy).toBe(1);
    expect(loadConfig({ ...env, TRUST_PROXY: 'true' }).trustProxy).toBe(1);
    expect(loadConfig({ ...env, TRUST_PROXY: '2' }).trustProxy).toBe(2);
    expect(
      loadConfig({ ...env, RAILWAY_PUBLIC_DOMAIN: 'x', TRUST_PROXY: 'false' }).trustProxy,
    ).toBe(0);
  });

  describe('behind one proxy', () => {
    let h: Harness;
    beforeAll(async () => {
      h = await startHarness({ TRUST_PROXY: '1' });
    });
    afterAll(async () => {
      await h.close();
    });

    it('limits password guesses by the address the proxy saw, not one the client wrote', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) {
        const r = await fetch(`${h.tool}/admin/login`, {
          method: 'POST',
          body: new URLSearchParams({ password: 'wrong password' }),
          // The client writes the first address; the proxy adds the real one last.
          headers: { 'x-forwarded-for': `10.0.0.${i}, 203.0.113.7` },
        });
        statuses.push(r.status);
      }
      expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
      expect(statuses[10]).toBe(429);
    });
  });
});

describe('reading files off the main thread', () => {
  it('reads files in a worker', async () => {
    const docx = makeDocx(['The worker reads this paragraph.']);
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        extractTextIsolated(docx, 'essay.docx', 'application/octet-stream'),
      ),
    );
    for (const r of results) expect(r.text).toContain('The worker reads this paragraph.');
    expect(await extractTextIsolated(Buffer.from('plain words'), 'a.txt', 'text/plain')).toEqual({
      text: 'plain words',
    });
  });

  it('stops a file that takes too long and calls it unreadable', async () => {
    const started = Date.now();
    const out = await extractTextIsolated(Buffer.from('<p>slow</p>'), 'a.html', 'text/html', {
      timeoutMs: 1,
    });
    expect(out).toEqual({ text: null, reason: 'unreadable' });
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
