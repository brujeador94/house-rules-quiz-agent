import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Starts the app with the two rules pages served from this folder instead of GitHub.
 * For work without internet, or before the repository is public.
 */
const buildings = ['harbor-lofts', 'pine-court'];

const pages = createServer(async (request, response) => {
  const building = buildings.find((name) => request.url === `/house-rules-${name}.md`);
  if (!building) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  response.end(await readFile(new URL(`../house-rules/house-rules-${building}.md`, import.meta.url)));
});
pages.listen(0, '127.0.0.1');
await once(pages, 'listening');
// Does not keep the process alive when the app stops.
pages.unref();

const host = `localhost:${(pages.address() as AddressInfo).port}`;
process.env['HOUSE_RULES'] = buildings.map((name) => `${name}=http://${host}/house-rules-${name}.md`).join(',');
process.env['RULES_ALLOWED_HOSTS'] = `${host},raw.githubusercontent.com,gist.githubusercontent.com,github.com,gist.github.com`;
await import('../src/server.ts');
