import { extractTextIsolated } from '@textwin/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { startHarness, type Harness } from './support/setup';
import { makeDocx } from './support/documents';

describe('trusting proxies', () => {
  const env = { DATABASE_URL: 'postgres://x', TEXTWIN_SECRET: 's'.repeat(40) };
  it('uses X-Real-IP on Railway and never trusts every hop', () => {
    expect(loadConfig(env)).toMatchObject({ trustProxy: 0, clientIpHeader: null });
    expect(loadConfig({ ...env, RAILWAY_PUBLIC_DOMAIN: 'x.up.railway.app' })).toMatchObject({
      trustProxy: 0,
      clientIpHeader: 'x-real-ip',
    });
    expect(loadConfig({ ...env, CLIENT_IP_HEADER: 'CF-Connecting-IP' }).clientIpHeader).toBe(
      'cf-connecting-ip',
    );
    expect(loadConfig({ ...env, TRUST_PROXY: 'true' }).trustProxy).toBe(1);
    expect(loadConfig({ ...env, TRUST_PROXY: '2' }).trustProxy).toBe(2);
    expect(loadConfig({ ...env, TRUST_PROXY: 'false' }).trustProxy).toBe(0);
  });

  describe('behind a proxy that sets X-Real-IP', () => {
    let h: Harness;
    beforeAll(async () => {
      h = await startHarness({ CLIENT_IP_HEADER: 'x-real-ip' });
    });
    afterAll(async () => {
      await h.close();
    });

    it('limits password guesses by X-Real-IP, whatever X-Forwarded-For says', async () => {
      const guess = (i: number, realIp: string) =>
        fetch(`${h.tool}/admin/login`, {
          method: 'POST',
          body: new URLSearchParams({ password: 'wrong password' }),
          headers: { 'x-forwarded-for': `10.0.0.${i}`, 'x-real-ip': realIp },
        }).then((r) => r.status);
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) statuses.push(await guess(i, '203.0.113.7'));
      expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
      expect(statuses[10]).toBe(429);
      // Someone else at another address is not held up.
      expect(await guess(0, '198.51.100.9')).toBe(401);
    });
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
