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

/**
 * Why a remote file could not be read, in words the reader can act on.
 *
 * The engine only ever says that it found no file, so the server is asked once
 * more for a single byte, with the same header the engine sends. If the browser
 * will not even say what the answer was, that is what CORS looks like.
 */
export async function remoteError(url: string, error: unknown): Promise<Error> {
  let status: number;
  try {
    const response = await fetch(url, { headers: { Range: "bytes=0-0" } });
    status = response.status;
    void response.body?.cancel();
  } catch {
    return new Error(
      "Could not read that URL. Its server may be unreachable, or may not allow other sites to read the file (CORS); the browser does not say which.",
    );
  }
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
  return new Error(
    withPlainUrls(error instanceof Error ? error.message : "The engine could not read that."),
  );
}
