/**
 * @vitest-environment jsdom
 *
 * Where a save to a gist goes, by what is in the form's fields.
 */
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SharePanel } from "./SharePanel";

const ID = "aa11bb22cc33dd44ee55ff66aa77bb88";

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

/** Fill in the form, press its button, and say what GitHub was asked and what the panel says. */
async function save(gist: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    asked.push(`${init.method} ${url}`);
    return Response.json({ id: ID, html_url: `https://gist.github.com/someone/${ID}`, files: {} });
  });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    el.remove();
  });
  await act(async () =>
    root.render(
      <SharePanel
        ready
        inAddress
        remember={false}
        buildLink={async () => null}
        buildFiles={async () => [{ name: "a.csv", content: "a,b\n1,2", mime: "text/csv" }]}
        description=""
        loadedGistId={null}
        onSaved={() => true}
      />,
    ),
  );
  const field = (label: string) =>
    [...el.querySelectorAll("label.field")]
      .find((l) => l.textContent?.startsWith(label))!
      .querySelector("input")!;
  const type = (input: HTMLInputElement, text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await type(field("Token"), "ghp_x");
  await type(field("Update existing gist"), gist);
  await act(async () => el.querySelector<HTMLButtonElement>(".btn-primary")!.click());
  return {
    asked,
    id: field("Update existing gist").value,
    warning: el.querySelector(".warn")?.textContent,
  };
}

test("the gist to update can be given by its address or its id, as when opening one", async () => {
  for (const gist of [ID, ` ${ID} `, `https://gist.github.com/someone/${ID}#file-a-csv`]) {
    const { asked, id, warning } = await save(gist);
    expect(asked).toEqual([`PATCH https://api.github.com/gists/${ID}`]);
    expect(id).toBe(ID);
    expect(warning).toBeUndefined();
  }
});

test("what is no gist is not sent, nor taken for a new one", async () => {
  const { asked, id, warning } = await save("https://example.com/a.csv");
  expect(asked).toEqual([]);
  expect(warning).toBe("Not a gist URL or ID.");
  expect(id).toBe("https://example.com/a.csv");
  expect((await save("  ")).asked).toEqual(["POST https://api.github.com/gists"]);
});
