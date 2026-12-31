import { afterEach, expect, test, vi } from "vitest";
import { extractGistId, fetchGist, gistFileText, saveGist, type Gist } from "./gist";
import { chooseGistFile } from "./index";

const ID = "aa11bb22cc33dd44ee55ff66aa77bb88";
const RAW = `https://gist.githubusercontent.com/someone/${ID}/raw/abc/edges.csv`;

interface Call {
  url: string;
  method: string;
  auth: string | null;
}

/** Stand in for GitHub, and keep what it was asked and with which token. */
function github(answer: (call: Call) => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const auth = new Headers(init.headers).get("authorization");
    const call = { url, method: init.method ?? "GET", auth };
    calls.push(call);
    return answer(call);
  });
  return calls;
}

const refused = () => Response.json({ message: "Bad credentials" }, { status: 401 });

const gist = (file: Record<string, unknown> = {}) =>
  Response.json({
    id: ID,
    html_url: `https://gist.github.com/someone/${ID}`,
    files: { "edges.csv": { filename: "edges.csv", content: "a,b\n1,2", raw_url: RAW, ...file } },
  });

afterEach(() => vi.unstubAllGlobals());

test("a refused token does not stand between the reader and a public gist", async () => {
  const calls = github(({ auth }) => (auth ? refused() : gist()));
  const loaded = await fetchGist(ID, "expired");
  expect(loaded.files.map((f) => f.name)).toEqual(["edges.csv"]);
  expect(loaded.tokenRefused).toBe(true);
  expect(calls.map((c) => c.auth)).toEqual(["Bearer expired", null]);
});

test("a token that works, or none at all, asks once and reports nothing", async () => {
  const calls = github(() => gist());
  expect((await fetchGist(ID, "good")).tokenRefused).toBe(false);
  expect((await fetchGist(ID, null)).tokenRefused).toBe(false);
  expect(calls.map((c) => c.auth)).toEqual(["Bearer good", null]);
});

test("when the gist needs a token, the refusal is said along with the failure", async () => {
  const calls = github(({ auth }) => (auth ? refused() : new Response("", { status: 404 })));
  await expect(fetchGist(ID, "expired")).rejects.toThrow(/refused the saved token.*No gist found/);
  expect(calls).toHaveLength(2);
});

test("only a refused token is tried again", async () => {
  const calls = github(() => new Response("", { status: 404 }));
  await expect(fetchGist(ID, "good")).rejects.toThrow(/^No gist found/);
  expect(calls).toHaveLength(1);
});

test("a write with a refused token fails rather than going out again", async () => {
  const calls = github(refused);
  const files = [{ name: "a.csv", content: "a" }];
  await expect(saveGist({ description: "", files, token: "expired" })).rejects.toThrow(/401/);
  await expect(saveGist({ id: ID, description: "", files, token: "expired" })).rejects.toThrow(
    /401/,
  );
  expect(calls.map((c) => c.method)).toEqual(["POST", "PATCH"]);
});

test("the rest of a long file is fetched whole, and without the token", async () => {
  const calls = github(({ url }) =>
    url === RAW ? new Response("a,b\n1,2\n3,4") : gist({ truncated: true }),
  );
  const { files } = await fetchGist(ID, "good");
  expect(await gistFileText(files[0])).toBe("a,b\n1,2\n3,4");
  expect(calls.at(-1)).toEqual({ url: RAW, method: "GET", auth: null });
});

test("an error page is never taken for the rest of a long file", async () => {
  github(({ url }) =>
    url === RAW
      ? new Response("429: Too Many Requests", { status: 429 })
      : gist({ truncated: true }),
  );
  const { files } = await fetchGist(ID, null);
  await expect(gistFileText(files[0])).rejects.toThrow(/edges\.csv.*429/);
});

test("a file GitHub sent whole is not asked for again", async () => {
  const calls = github(() => gist({ truncated: false }));
  const { files } = await fetchGist(ID, null);
  expect(await gistFileText(files[0])).toBe("a,b\n1,2");
  expect(calls).toHaveLength(1);
});

test("a bare id may have a file of the gist behind it", () => {
  expect(extractGistId(`${ID}#file-edges-csv`)).toBe(ID);
  expect(extractGistId("4062045#file-readme-md")).toBe("4062045");
  expect(extractGistId("#file-edges-csv")).toBeNull();
});

test("gists from before hashed ids are known by a number", () => {
  const old = "4062045";
  expect(extractGistId(old)).toBe(old);
  expect(extractGistId("1")).toBe("1");
  expect(extractGistId(`https://gist.github.com/mbostock/${old}`)).toBe(old);
  expect(extractGistId(`https://gist.github.com/mbostock/${old}#file-readme-md`)).toBe(old);
  expect(extractGistId(`https://gist.github.com/raw/${old}/miserables.json`)).toBe(old);
  expect(extractGistId(`https://gist.githubusercontent.com/mbostock/${old}/raw/d27d/a.csv`)).toBe(
    old,
  );
  expect(extractGistId(`https://api.github.com/gists/${old}`)).toBe(old);
  expect(extractGistId(`https://api.github.com/gists/${old}/commits`)).toBe(old);
});

test("a user whose name is a number is not taken for a gist", () => {
  expect(extractGistId(`https://gist.github.com/1000/${ID}`)).toBe(ID);
  expect(extractGistId("https://gist.github.com/1000/4062045")).toBe("4062045");
  // Twenty digits is also what a hashed id can look like.
  expect(extractGistId(`https://gist.github.com/${"1".repeat(20)}/${ID}`)).toBe(ID);
  // GitHub shows user 1000 here, although there is a gist 1000 as well.
  expect(extractGistId("https://gist.github.com/1000")).toBeNull();
  expect(extractGistId("https://gist.github.com/1000/starred")).toBeNull();
  expect(extractGistId("https://api.github.com/users/1000")).toBeNull();
  // On the main site a name and a number is a repository.
  expect(extractGistId("https://github.com/someone/2048")).toBeNull();
  expect(extractGistId("https://github.com/1000")).toBeNull();
});

/** A gist whose files are given as GitHub sends them: `whole` is what raw_url has. */
function gistOf(files: { name: string; sent: string; whole?: string | null }[]): Gist {
  return {
    id: ID,
    htmlUrl: "",
    files: files.map(({ name, sent, whole }) => ({
      name,
      content: sent,
      rawUrl: whole === undefined ? undefined : `https://raw/${name}`,
    })),
  };
}

function raws(gist: Gist, whole: Record<string, string>): Call[] {
  return github(({ url }) => {
    const file = gist.files.find((f) => f.rawUrl === url);
    const text = file && whole[file.name];
    return text === undefined ? new Response("no", { status: 500 }) : new Response(text);
  });
}

const GRAPHML = '<?xml version="1.0"?>\n<graphml><graph edgedefault="directed"/></graphml>';
const long = `a,b\n${"1,2\n".repeat(1000)}`;

test("a file GitHub sent without its text is read before it is passed over", async () => {
  // GitHub sends about a megabyte for a whole gist, and what comes after that
  // arrives empty and marked truncated, however short it is.
  const gist = gistOf([
    { name: "a-data.csv", sent: long, whole: null },
    { name: "b-more.csv", sent: "", whole: null },
    { name: "network.xml", sent: "", whole: null },
    { name: "zebra.xml", sent: "", whole: null },
  ]);
  const calls = raws(gist, { "a-data.csv": long, "network.xml": GRAPHML, "zebra.xml": GRAPHML });
  expect(await chooseGistFile(gist, null)).toEqual({ name: "network.xml", text: GRAPHML });
  // Asked for once, and for nothing the choice did not turn on.
  expect(calls.map((c) => c.url)).toEqual(["https://raw/b-more.csv", "https://raw/network.xml"]);
});

test("a graph is told by its content whatever its file is called", async () => {
  const tables = { name: "a-data.csv", sent: "a,b\n1,2" };
  const sent = gistOf([tables, { name: "network.csv", sent: GRAPHML }]);
  expect(await chooseGistFile(sent, null)).toEqual({ name: "network.csv", text: GRAPHML });

  const cut = gistOf([tables, { name: "network.csv", sent: "", whole: null }]);
  raws(cut, { "network.csv": GRAPHML });
  expect(await chooseGistFile(cut, null)).toEqual({ name: "network.csv", text: GRAPHML });
});

test("no more of a table is fetched than shows that it is one", async () => {
  const gist = gistOf([
    { name: "a-data.csv", sent: long.slice(0, 100), whole: null },
    { name: "network.xml", sent: "", whole: null },
  ]);
  let sent = 0;
  let brokenOff = false;
  const endless = new ReadableStream<Uint8Array>({
    pull(stream) {
      sent += long.length;
      stream.enqueue(new TextEncoder().encode(long));
    },
    cancel() {
      brokenOff = true;
    },
  });
  github(({ url }) => new Response(url.endsWith(".csv") ? endless : GRAPHML));
  expect((await chooseGistFile(gist, null)).name).toBe("network.xml");
  expect(brokenOff).toBe(true);
  expect(sent).toBeLessThan(10 * long.length);
});

test("a file cut off before its first tag is read before it is passed over", async () => {
  const gist = gistOf([
    { name: "a-data.csv", sent: "a,b\n1,2" },
    { name: "network.xml", sent: GRAPHML.slice(0, 25), whole: null },
  ]);
  raws(gist, { "network.xml": GRAPHML });
  expect(await chooseGistFile(gist, null)).toEqual({ name: "network.xml", text: GRAPHML });
});

test("a file that cannot be read does not keep the others from opening", async () => {
  const gist = gistOf([
    { name: "a-data.csv", sent: "a,b\n1,2" },
    { name: "broken.xml", sent: "", whole: null },
    { name: "network.xml", sent: "", whole: null },
  ]);
  raws(gist, { "network.xml": GRAPHML });
  expect((await chooseGistFile(gist, null)).name).toBe("network.xml");
  raws(gist, {});
  expect(await chooseGistFile(gist, null)).toEqual({ name: "a-data.csv", text: "a,b\n1,2" });
});

test("a file named by the link is the only one read, and one nobody has is no name", async () => {
  const gist = gistOf([
    { name: "a.xml", sent: "", whole: null },
    { name: "b.csv", sent: "", whole: null },
  ]);
  const calls = raws(gist, { "a.xml": GRAPHML, "b.csv": "a,b\n1,2" });
  expect(await chooseGistFile(gist, "b-csv")).toEqual({ name: "b.csv", text: "a,b\n1,2" });
  expect(calls.map((c) => c.url)).toEqual(["https://raw/b.csv"]);
  expect((await chooseGistFile(gist, "c-csv")).name).toBe("a.xml");
});
