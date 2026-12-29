import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseRules } from '../../src/rules/parse-rules.ts';

export const BUILDINGS = ['harbor-lofts', 'pine-court'] as const;

export function readPage(building: string): string {
  return readFileSync(new URL(`../../house-rules/house-rules-${building}.md`, import.meta.url), 'utf8');
}

export const readHouse = (building: string) => parseRules(readPage(building));

/** A small web server for rules pages. Tests can change or remove a page while it runs. */
export async function startRulesServer(): Promise<{
  host: string;
  pages: Map<string, { body: string; type?: string; status?: number; location?: string }>;
  urlOf: (name: string) => string;
  close: () => Promise<void>;
}> {
  const pages = new Map<string, { body: string; type?: string; status?: number; location?: string }>();
  for (const building of BUILDINGS) pages.set(building, { body: readPage(building) });
  const server = createServer((request, response) => {
    const page = pages.get((request.url ?? '').slice(1));
    if (!page) {
      response.writeHead(404).end('404: Not Found');
      return;
    }
    response.writeHead(page.status ?? 200, {
      'content-type': page.type ?? 'text/plain; charset=utf-8',
      ...(page.location ? { location: page.location } : {}),
    });
    response.end(page.body);
  });
  const host = `127.0.0.1:${await listen(server)}`;
  return { host, pages, urlOf: (name) => `http://${host}/${name}`, close: () => stop(server) };
}

/** Opens a server for a test. When a test fails before it closes the server, the run still ends. */
export async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  return (server.address() as AddressInfo).port;
}

export async function stop(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
