import { expect, test } from "vitest";
import type { Row } from "../types";
import { pivot } from "./pivot";

const rows: Row[] = [
  { team: "red", hours: 10 },
  { team: "red", hours: null },
  { team: "red", hours: "" },
  { team: "blue", hours: 4 },
  { team: "blue", hours: 0 },
  { team: "green", hours: null },
];

test("an average is over the rows holding a number", () => {
  expect(pivot(rows, "team", "avg:hours")).toEqual([
    { key: "red", value: 10 },
    { key: "blue", value: 2 },
    { key: "green", value: null },
  ]);
});

test("a group with no numbers has no sum either, and sorts last", () => {
  const owed: Row[] = [...rows, { team: "grey", hours: -3 }];
  expect(pivot(owed, "team", "sum:hours")).toEqual([
    { key: "red", value: 10 },
    { key: "blue", value: 4 },
    { key: "grey", value: -3 },
    { key: "green", value: null },
  ]);
});

test("a count is over every row", () => {
  expect(pivot(rows, "team", "count")).toEqual([
    { key: "red", value: 3 },
    { key: "blue", value: 2 },
    { key: "green", value: 1 },
  ]);
});
