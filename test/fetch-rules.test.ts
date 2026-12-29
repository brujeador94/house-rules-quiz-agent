import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { checkRulesUrl, fetchRulesPage, RulesUnavailableError } from '../src/rules/fetch-rules.ts';
import { listen, readPage, startRulesServer, stop } from './helpers/house-rules.ts';

describe('fetching the rules page', () => {
  let rules: Awaited<ReturnType<typeof startRulesServer>>;
  before(async () => {
    rules = await startRulesServer();
  });
  after(() => rules.close());
  const fetchPage = (name: string, options = {}) => fetchRulesPage(rules.urlOf(name), { allowedHosts: [rules.host], ...options });
  const fails = (work: Promise<string>, message: RegExp) =>
    assert.rejects(work, (error) => error instanceof RulesUnavailableError && message.test(error.message));

  it('returns the page as it is', async () => {
    assert.equal(await fetchPage('harbor-lofts'), readPage('harbor-lofts'));
  });

  it('follows a redirect to an allowed host, like a Gist does', async () => {
    rules.pages.set('moved', { body: '', status: 302, location: '/pine-court' });
    assert.equal(await fetchPage('moved'), readPage('pine-court'));
  });

  it('does not follow a redirect to another host', async () => {
    rules.pages.set('trap', { body: '', status: 302, location: 'http://169.254.169.254/latest/meta-data' });
    await fails(fetchPage('trap'), /169\.254\.169\.254 is not listed/);
  });

  it('gives up on a redirect loop', async () => {
    rules.pages.set('loop', { body: '', status: 301, location: '/loop' });
    await fails(fetchPage('loop'), /Too many redirects/);
  });

  it('explains when the address is a web page and not a raw file', async () => {
    // Large like a real GitHub page, so the reason must come from the type and not from the size.
    rules.pages.set('page', { body: `<!doctype html><title>GitHub</title>${' '.repeat(400_000)}`, type: 'text/html; charset=utf-8' });
    await fails(fetchPage('page'), /address of the raw file/);
    rules.pages.set('sneaky', { body: '\n<HTML><body>x</body></HTML>', type: 'text/plain' });
    await fails(fetchPage('sneaky'), /address of the raw file/);
  });

  it('refuses a page that is too large', async () => {
    rules.pages.set('huge', { body: 'x'.repeat(300 * 1024) });
    await fails(fetchPage('huge'), /larger than 256 KB/);
  });

  it('reports a missing page and a server that is down', async () => {
    await fails(fetchPage('nothing'), /HTTP 404/);
    await fails(fetchRulesPage('http://127.0.0.1:9/x.md', { allowedHosts: ['127.0.0.1:9'] }), /cannot be reached/);
  });

  it('does not wait forever', async (t) => {
    const slow: Server = createServer(() => undefined);
    const host = `127.0.0.1:${await listen(slow)}`;
    t.after(() => stop(slow));
    await fails(fetchRulesPage(`http://${host}/x.md`, { allowedHosts: [host], timeoutMs: 100 }), /did not answer in time/);
  });
});

describe('the address of the rules page', () => {
  const allowed = ['raw.githubusercontent.com', 'internal.example'];
  const refused: Array<[url: string, reason: RegExp]> = [
    ['http://raw.githubusercontent.com/a.md', /must use https/],
    ['http://internal.example/a.md', /must use https/],
    ['https://example.com/a.md', /is not listed/],
    ['https://raw.githubusercontent.com.evil.example/a.md', /is not listed/],
    ['https://raw.githubusercontent.com:8443/a.md', /is not listed/],
    ['https://user:pass@raw.githubusercontent.com/a.md', /user name or a password/],
    ['file:///etc/passwd', /is not listed/],
    ['not an address', /not a valid address/],
  ];
  for (const [url, reason] of refused) it(`refuses ${url}`, () => assert.throws(() => checkRulesUrl(url, allowed), reason));
  it('accepts a raw file over https', () => {
    assert.equal(checkRulesUrl('https://raw.githubusercontent.com/me/repo/main/a.md', allowed).hostname, 'raw.githubusercontent.com');
  });
});
