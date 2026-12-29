/**
 * Reads the Markdown page. The address comes from staff, but the server still treats it as
 * untrusted: only listed hosts, only https, a time limit, a size limit, and every redirect is
 * checked again. Otherwise this function could be used to read addresses inside our own network.
 */

export class RulesUnavailableError extends Error {
  override name = 'RulesUnavailableError';
}

export interface FetchRulesOptions {
  /** Host names, with the port if there is one: raw.githubusercontent.com, localhost:4000 */
  allowedHosts: readonly string[];
  timeoutMs?: number;
  maxBytes?: number;
}

const MAX_REDIRECTS = 3;
const NOT_MARKDOWN = 'This address returns a web page, not Markdown. Use the address of the raw file.';

export async function fetchRulesPage(url: string, options: FetchRulesOptions): Promise<string> {
  const { allowedHosts, timeoutMs = 8_000, maxBytes = 256 * 1024 } = options;
  const signal = AbortSignal.timeout(timeoutMs);
  let target = checkRulesUrl(url, allowedHosts);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: Response;
    try {
      response = await fetch(target, { redirect: 'manual', signal, headers: { accept: 'text/markdown, text/plain' } });
    } catch (error) {
      throw new RulesUnavailableError(
        signal.aborted ? `${target.host} did not answer in time` : `${target.host} cannot be reached: ${reasonOf(error)}`,
      );
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      target = checkRulesUrl(new URL(response.headers.get('location') ?? '', target).href, allowedHosts);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new RulesUnavailableError(`${target.href} answered with HTTP ${response.status}`);
    }
    if (/html/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel();
      throw new RulesUnavailableError(NOT_MARKDOWN);
    }
    const markdown = await readText(response, maxBytes, signal);
    if (/^\s*<(?:!doctype|html)/i.test(markdown)) throw new RulesUnavailableError(NOT_MARKDOWN);
    return markdown;
  }
  throw new RulesUnavailableError('Too many redirects');
}

export function checkRulesUrl(url: string, allowedHosts: readonly string[]): URL {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new RulesUnavailableError(`"${url}" is not a valid address`);
  }
  if (target.username || target.password) {
    throw new RulesUnavailableError('The address must not contain a user name or a password');
  }
  if (!allowedHosts.includes(target.host)) {
    throw new RulesUnavailableError(`${target.host || url} is not listed in RULES_ALLOWED_HOSTS`);
  }
  const isThisMachine = target.hostname === 'localhost' || target.hostname === '127.0.0.1';
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && isThisMachine)) {
    throw new RulesUnavailableError('The address must use https');
  }
  return target;
}

async function readText(response: Response, maxBytes: number, signal: AbortSignal): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new RulesUnavailableError(`The page is larger than ${maxBytes / 1024} KB`);
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof RulesUnavailableError) throw error;
    throw new RulesUnavailableError(signal.aborted ? 'The page did not arrive in time' : reasonOf(error));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  return error.cause instanceof Error ? error.cause.message : error.message;
}
