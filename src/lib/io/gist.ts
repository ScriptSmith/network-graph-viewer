/**
 * GitHub gists as a place to keep graphs.
 *
 * Reading needs nothing: the gists API is CORS-enabled and allows 60
 * unauthenticated requests an hour per IP. Writing needs a token, and a
 * Personal Access Token is the only route that avoids registering a GitHub
 * App, because the OAuth device flow wants a client id and a client id means
 * an app. The token is sent to api.github.com and nowhere else.
 */

const API = "https://api.github.com";
const TOKEN_KEY = "ngv.gist.token";

export interface GistFile {
  name: string;
  /** The start of a long file, and none of one after it; `gistFileText` has it all. */
  content: string;
  /** Where the whole of it is, when `content` is not. */
  rawUrl?: string;
}

export interface Gist {
  id: string;
  files: GistFile[];
  htmlUrl: string;
  /** GitHub would not have the saved token, and the gist was read without it. */
  tokenRefused?: boolean;
}

/** What an id has looked like for years: 20 or 32 hex digits. */
const HASHED_ID = /^[0-9a-f]{20,32}$/i;
/** The first gists were numbered instead, and still answer to their numbers. */
const NUMBERED_ID = /^\d{1,19}$/;

function isGistId(text: string | undefined): text is string {
  return text !== undefined && (HASHED_ID.test(text) || NUMBERED_ID.test(text));
}

/**
 * Pull a gist id out of whatever the user pasted: the gist page, a raw file
 * URL, an API URL, or the bare id. Any of them may end in the `#file-…` that
 * `extractGistFileHint` reads.
 */
export function extractGistId(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  const [bare] = trimmed.split("#");
  if (isGistId(bare)) return bare;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);
  const isGistHost =
    host === "gist.github.com" ||
    host === "gist.githubusercontent.com" ||
    host === "api.github.com" ||
    host === "github.com";
  if (!isGistHost) return null;

  // api.github.com/gists/<id>, gist.github.com/<user>/<id> and the raw form of
  // the same. A number is an id only in that second place. In the first it is a
  // user, which is who GitHub shows at gist.github.com/<number> if there is one,
  // and on github.com it is a repository.
  const idComesSecond = host === "api.github.com" ? segments[0] === "gists" : host !== "github.com";
  if (idComesSecond && isGistId(segments[1])) return segments[1];
  return segments.find((segment) => HASHED_ID.test(segment)) ?? null;
}

/** `#file-my-data-csv` in a gist URL points at one file; recover its name. */
export function extractGistFileHint(input: string): string | null {
  const hash = input.includes("#") ? input.slice(input.indexOf("#") + 1) : "";
  if (!hash.startsWith("file-")) return null;
  return hash.slice(5);
}

/** Does a hinted fragment name this file? GitHub turns all but letters, digits and `_` to dashes. */
export function matchesFileHint(fileName: string, hint: string): boolean {
  return fileName.toLowerCase().replace(/[^a-z0-9_]+/g, "-") === hint.toLowerCase();
}

function authHeaders(token: string | null): HeadersInit {
  const headers: HeadersInit = { Accept: "application/vnd.github+json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function failure(response: Response, action: string): Promise<Error> {
  if (response.status === 404) {
    return new Error(`No gist found (404). Private gists need a token with the gist scope.`);
  }
  if (response.status === 401) return new Error("GitHub rejected that token (401).");
  if (response.status === 403) {
    const remaining = response.headers.get("x-ratelimit-remaining");
    if (remaining === "0") {
      return new Error(
        "GitHub's rate limit for anonymous requests is used up (60/hour). Adding a token raises it.",
      );
    }
    return new Error("GitHub refused the request (403).");
  }
  let detail = "";
  try {
    const body = (await response.json()) as { message?: string };
    detail = body.message ? `: ${body.message}` : "";
  } catch {
    detail = "";
  }
  return new Error(`Could not ${action} (${response.status})${detail}.`);
}

interface RawGist {
  id: string;
  html_url: string;
  files: Record<
    string,
    { filename: string; content: string; truncated?: boolean; raw_url: string } | null
  >;
}

export async function fetchGist(id: string, token = readToken()): Promise<Gist> {
  const url = `${API}/gists/${id}`;
  let response = await fetch(url, { headers: authHeaders(token) });
  // An expired token is refused even for a gist anyone may read, so the read
  // gets a second try as anyone.
  const tokenRefused = response.status === 401 && Boolean(token);
  if (tokenRefused) response = await fetch(url, { headers: authHeaders(null) });
  if (!response.ok) {
    const error = await failure(response, "load that gist");
    if (!tokenRefused) throw error;
    throw new Error(`GitHub refused the saved token (401). Without it: ${error.message}`);
  }
  const raw = (await response.json()) as RawGist;

  const files: GistFile[] = [];
  for (const entry of Object.values(raw.files)) {
    if (!entry) continue;
    files.push({
      name: entry.filename,
      content: entry.content,
      rawUrl: entry.truncated ? entry.raw_url : undefined,
    });
  }
  if (files.length === 0) throw new Error("That gist has no files.");
  return {
    id: raw.id,
    files,
    htmlUrl: raw.html_url,
    tokenRefused,
  };
}

/**
 * A file from where the whole of it is. The API sends about a megabyte for a
 * gist and says where the rest is, which is another host, so the token stays
 * out of the request. Asked for one file at a time, because the raw host does
 * not serve every size and a file nobody is opening should not fail the one
 * they are.
 */
async function fetchRaw(name: string, rawUrl: string): Promise<Response> {
  const response = await fetch(rawUrl);
  if (response.ok) return response;
  throw new Error(`Could not load the whole of ${name} from that gist (${response.status}).`);
}

/** The whole text of a file. */
export async function gistFileText({ name, content, rawUrl }: GistFile): Promise<string> {
  return rawUrl === undefined ? content : (await fetchRaw(name, rawUrl)).text();
}

/**
 * The whole text of a file GitHub cut short, or null when the first so many
 * characters show that it isn't wanted. The rest is then not downloaded.
 */
export async function gistFileIf(
  { name, content, rawUrl }: GistFile,
  isWanted: (opening: string) => boolean,
  chars: number,
): Promise<string | null> {
  const { body } = rawUrl === undefined ? new Response(content) : await fetchRaw(name, rawUrl);
  if (body === null) return null;
  const [start, whole] = body.tee();
  const reader = start.pipeThrough(new TextDecoderStream()).getReader();
  let opening = "";
  while (opening.length < chars) {
    const { done, value } = await reader.read();
    if (done) break;
    opening += value;
  }
  void reader.cancel();
  if (isWanted(opening)) return new Response(whole).text();
  void whole.cancel();
  return null;
}

export interface SaveGistOptions {
  /** Omit to create a new gist, supply to update an existing one. */
  id?: string;
  description: string;
  files: GistFile[];
  isPublic?: boolean;
  token: string;
}

export async function saveGist(options: SaveGistOptions): Promise<Gist> {
  const body: Record<string, unknown> = {
    description: options.description,
    files: Object.fromEntries(options.files.map((f) => [f.name, { content: f.content }])),
  };
  if (!options.id) body.public = options.isPublic ?? false;

  const response = await fetch(options.id ? `${API}/gists/${options.id}` : `${API}/gists`, {
    method: options.id ? "PATCH" : "POST",
    headers: { ...authHeaders(options.token), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw await failure(response, options.id ? "update that gist" : "create a gist");
  const raw = (await response.json()) as RawGist;
  return {
    id: raw.id,
    files: Object.values(raw.files)
      .filter((f): f is NonNullable<typeof f> => f !== null)
      .map((f) => ({ name: f.filename, content: f.content })),
    htmlUrl: raw.html_url,
  };
}

/**
 * The token lives in sessionStorage by default, so closing the tab forgets it.
 * "Remember on this device" promotes it to localStorage, which is a real
 * trade: convenience against a token sitting in browser storage.
 */
export function readToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function writeToken(token: string, remember: boolean): void {
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
    if (remember) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage can be blocked entirely; the token still works for this run.
  }
}

export function clearToken(): void {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Nothing to clean up if storage was unavailable.
  }
}

export function isTokenRemembered(): boolean {
  try {
    return localStorage.getItem(TOKEN_KEY) !== null;
  } catch {
    return false;
  }
}
