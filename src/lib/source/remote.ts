import { JSON_EXTENSIONS } from "../io/json";

/**
 * A link without its query and fragment, which is as much of one as is ever
 * kept or shown. A signed link carries its key there, and whoever holds that
 * can read the file until it expires.
 */
export function plainUrl(url: string): string {
  const parsed = new URL(url);
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

/** The same for every link in a message, since a browser's errors quote them whole. */
function withPlainUrls(text: string): string {
  return text.replace(/(https?:\/\/[^\s"'?#]+)[?#][^\s"']*/gi, "$1");
}

/** What the last path segment of a URL calls the file, for the reader choice. */
export function urlFileName(url: string): string {
  try {
    const tail = new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "";
    return tail || "remote";
  } catch {
    return "remote";
  }
}

/** Why a link is not opened at all, or null when it may be. */
export function checkUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "That does not look like a URL.";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return "Only http(s) URLs can be opened.";
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return "URLs carrying credentials are not opened: a workspace must never hold a secret.";
  }
  return null;
}

/** Whether a link is to JSON, which the app reads itself, as it does a dropped file. */
export function isJsonUrl(url: string): boolean {
  const name = urlFileName(url).toLowerCase();
  return JSON_EXTENSIONS.some((ext) => name.endsWith(ext));
}

/** The file behind a link, brought here whole. */
export async function fetchFile(url: string): Promise<File> {
  const refused = checkUrl(url);
  if (refused !== null) throw new Error(refused);
  const response = await fetch(url).catch(() => null);
  const failure = answerError(response);
  if (response === null || failure !== null) throw failure;
  try {
    return new File([await response.blob()], urlFileName(url));
  } catch {
    throw new Error("The download broke off before the whole file was here.");
  }
}

/**
 * What is wrong with a server's answer, or null when nothing is. No answer at
 * all, with the browser not saying why, is what CORS looks like.
 */
function answerError(response: Response | null): Error | null {
  if (response === null) {
    return new Error(
      "Could not read that URL. Its server may be unreachable, or may not allow other sites to read the file (CORS); the browser does not say which.",
    );
  }
  const { status } = response;
  if (status === 401 || status === 403) {
    return new Error(
      `The server refused that link (${status}). A signed link may have expired, or may not be complete.`,
    );
  }
  if (status === 404 || status === 410) {
    return new Error(`There is no file at that link (${status}).`);
  }
  if (status >= 400) {
    return new Error(`The server answered with an error (${status}) instead of the file.`);
  }
  return null;
}

/**
 * Why a remote file could not be read, in words the reader can act on.
 *
 * The engine only ever says that it found no file, so the server is asked once
 * more, the same way the engine asks, and the answer dropped once it has begun.
 */
export async function remoteError(url: string, error: unknown): Promise<Error> {
  const response = await fetch(url).catch(() => null);
  void response?.body?.cancel();
  return (
    answerError(response) ??
    new Error(
      withPlainUrls(error instanceof Error ? error.message : "The engine could not read that."),
    )
  );
}
