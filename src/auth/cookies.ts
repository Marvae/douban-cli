/** Upper bounds for pasted or file-provided cookie input. */
export const MAX_COOKIE_STDIN_BYTES = 16 * 1024;
export const MAX_COOKIE_FILE_BYTES = 128 * 1024;

export interface ParsedAuthCookies {
  dbcl2: string;
  ck?: string;
}
export interface AuthSession extends ParsedAuthCookies {
  cookies: string;
  source: string;
  accountId?: string;
  accountName?: string;
  updatedAt: string;
}
export interface VerifiedAuthSession extends AuthSession {
  accountId: string;
  accountName: string;
}

export function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function normalizeAuthCookieValue(value: string, stripQuotes = false): string | null {
  const trimmed = value.trim();
  const startsWithQuote = trimmed.startsWith('"');
  const endsWithQuote = trimmed.endsWith('"');
  if (stripQuotes && startsWithQuote !== endsWithQuote) return null;

  const normalized = stripQuotes && startsWithQuote ? trimmed.slice(1, -1).trim() : trimmed;
  return normalized && !normalized.includes(';') && ![...normalized].some(isControl) ? normalized : null;
}

function isControl(character: string): boolean {
  const code = character.charCodeAt(0);
  return code <= 0x1f || code === 0x7f;
}

function addParsedCookie(
  parsed: Partial<ParsedAuthCookies>,
  name: keyof ParsedAuthCookies,
  rawValue: string
): boolean {
  if (parsed[name] !== undefined) return false;
  const value = normalizeAuthCookieValue(rawValue, true);
  if (!value) return false;
  parsed[name] = value;
  return true;
}
/** Parse a Cookie request header and retain only the authentication cookies. */
export function parseCookieHeader(header: string): ParsedAuthCookies | null {
  if (!header || Buffer.byteLength(header, 'utf8') > MAX_COOKIE_STDIN_BYTES) return null;
  const withoutTrailingNewline = header.replace(/\r?\n$/, '');
  if ([...withoutTrailingNewline].some(isControl)) return null;

  const cleaned = withoutTrailingNewline.trim().replace(/^cookie\s*:\s*/i, '');
  if (!cleaned) return null;

  const parsed: Partial<ParsedAuthCookies> = {};
  for (const rawSegment of cleaned.split(';')) {
    const segment = rawSegment.trim();
    if (!segment) continue;

    const separator = segment.indexOf('=');
    if (separator <= 0) return null;
    const name = segment.slice(0, separator).trim();
    if (name !== 'dbcl2' && name !== 'ck') continue;
    if (!addParsedCookie(parsed, name, segment.slice(separator + 1))) return null;
  }

  return parsed.dbcl2
    ? { dbcl2: parsed.dbcl2, ...(parsed.ck ? { ck: parsed.ck } : {}) }
    : null;
}
function isSupportedDoubanCookieScope(value: string, includeSubdomainsValue: string): boolean {
  const domain = value.trim().toLowerCase().replace(/^\./, '');
  const flag = includeSubdomainsValue.trim().toUpperCase();
  if (domain === 'www.douban.com') return flag === 'TRUE' || flag === 'FALSE';
  return domain === 'douban.com' && flag === 'TRUE';
}
function isCurrentNetscapeCookie(expires: string): boolean {
  if (!/^\d+$/.test(expires)) return false;
  const timestamp = Number(expires);
  return Number.isSafeInteger(timestamp)
    && (timestamp === 0 || timestamp > Math.floor(Date.now() / 1000));
}
/** Parse a Netscape cookies.txt export and retain valid Douban authentication cookies. */
export function parseNetscapeCookies(contents: string): ParsedAuthCookies | null {
  if (!contents || Buffer.byteLength(contents, 'utf8') > MAX_COOKIE_FILE_BYTES) return null;

  const parsed: Partial<ParsedAuthCookies> = {};
  const lines = contents.replace(/^\uFEFF/, '').split(/\r?\n/);

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;

    const withoutHttpOnlyPrefix = rawLine.replace(/^#HttpOnly_/i, '');
    if (withoutHttpOnlyPrefix.trimStart().startsWith('#')) continue;

    const fields = withoutHttpOnlyPrefix.split('\t');
    if (fields.length !== 7) continue;

    const [domain, includeSubdomains, cookiePath, , expires, rawName, rawValue] = fields;
    const name = rawName.trim();
    if (name !== 'dbcl2' && name !== 'ck') continue;
    if (!isSupportedDoubanCookieScope(domain, includeSubdomains) || cookiePath.trim() !== '/') continue;
    if (!isCurrentNetscapeCookie(expires.trim())) continue;
    if (!addParsedCookie(parsed, name, rawValue)) return null;
  }

  return parsed.dbcl2
    ? { dbcl2: parsed.dbcl2, ...(parsed.ck ? { ck: parsed.ck } : {}) }
    : null;
}
export function normalizeDisplayText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return stripControlCharacters(value) || undefined;
}
export function buildCookieHeader(dbcl2: string, ck?: string): string {
  return ck ? `dbcl2=${dbcl2}; ck=${ck}` : `dbcl2=${dbcl2}`;
}
export function createSession(dbcl2: string, ck: string | undefined, source: string): AuthSession {
  return {
    dbcl2,
    ck,
    cookies: buildCookieHeader(dbcl2, ck),
    source,
    updatedAt: new Date().toISOString()
  };
}
export function reportRecoverableError(context: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[auth] ${context}: ${message}`);
}
export function stripControlCharacters(value: string): string {
  return [...value].map(character => isControl(character) ? ' ' : character).join('').trim();
}
