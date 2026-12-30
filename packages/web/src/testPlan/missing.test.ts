import type { PlanStep, StepTrace, TestNote } from "@planner/schema";
import { isDone } from "@planner/schema";
import { expect, test } from "vitest";
import { missingOf } from "./missing.ts";

const step = (by?: TestNote["by"]): PlanStep => ({
  id: "a.B.1",
  nodeId: "n",
  text: "It works",
  retired: false,
  ...(by && { test: { how: "Try it", by } }),
});
const place = (kind: "comment" | "test") => ({
  path: "a.ts",
  line: 1,
  kind,
  code: "",
});
const trace = (about: Partial<StepTrace>): StepTrace => ({
  state: "tagged",
  fingerprints: [],
  places: [place("comment"), place("test")],
  tests: [],
  savedAt: null,
  outdated: false,
  canAccept: true,
  ...about,
});
const failed = [{ name: "It works", outcome: "failed" as const }];

test.each<[string, PlanStep, StepTrace | undefined, string[]]>([
  ["nothing", step("test"), trace({ state: "tested" }), []],
  ["the note", step(), trace({ state: "tested" }), ["No test note"]],
  ["only the note, without code", step(), undefined, ["No test note"]],
  [
    "a test",
    step("test"),
    trace({ state: "planned", places: [] }),
    ["No test"],
  ],
  [
    "a test that passes",
    step("test"),
    trace({ tests: failed }),
    ["A test fails"],
  ],
  [
    "a new result",
    step("test"),
    trace({ tests: failed, outdated: true }),
    ["No passing result for the code as it is now"],
  ],
  [
    "code",
    step("test"),
    trace({ state: "planned", places: [place("test")] }),
    ["No code"],
  ],
])("proof.VIEW.2: a step can miss %s", (_, one, about, expected) => {
  expect(missingOf(one, about)).toEqual(expected);
});

test("proof.VIEW.3: a step that a person tests is done only when it is accepted", () => {
  const byHand = step("person");
  const passed = trace({ state: "tested" });
  expect(isDone(byHand, "tested")).toBe(false);
  expect(isDone(step("test"), "tested")).toBe(true);
  expect(missingOf(byHand, passed)).toEqual(["Not accepted by a person yet"]);
  expect(isDone(byHand, "accepted")).toBe(true);
  expect(missingOf(byHand, trace({ state: "accepted" }))).toEqual([]);
});
