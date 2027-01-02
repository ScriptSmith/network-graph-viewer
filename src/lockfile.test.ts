import { expect, test } from "vitest";
import lockfile from "../pnpm-lock.yaml?raw";

/**
 * pnpm refuses a download that doesn't match its hash, and takes whatever comes
 * for a package that has none. It drops the hash of a package named by its URL
 * (`xlsx`) when it adds or updates another one, so that has to be put back. For
 * a new version of it, `openssl dgst -sha512 -binary <tgz> | base64 -w0` gives
 * what comes after `sha512-`.
 */
test("every package in the lockfile has the hash that its download is held to", () => {
  const packages = lockfile.split("\npackages:\n")[1].split("\nsnapshots:\n")[0];
  const entries = packages.split(/\n(?= {2}\S)/).filter((entry) => entry.trim() !== "");
  expect(entries.length).toBeGreaterThan(100);

  const unhashed = entries.filter((entry) => !entry.includes("{integrity: sha512-"));
  expect(unhashed.map((entry) => entry.trim().split("\n")[0])).toEqual([]);
});
