import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { parsePlanFile, type StepTest } from "@planner/schema";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import example from "../../../examples/notifications.json" with {
  type: "json",
};
import type { Actor } from "./audit.ts";
import { type Database, openDatabase } from "./database.ts";
import { getPlan, importPlan, saveDraft, submitDraft } from "./plans.ts";
import { createProject, localPerson } from "./projects.ts";
import { approveAndSave, connectFolder, tracePlan } from "./repository.ts";
import { openSigner, type Signer } from "./signing.ts";
import { saveResults } from "./testResults.ts";

const parsed = parsePlanFile(example);
if (!parsed.ok) throw new Error("The example is not valid.");
const file = parsed.file;
const A = "notifications.ACCESS.1";
const B = "notifications.ACCESS.2";

let db: Database;
let close: () => Promise<void>;
let folder: string;
let me: Actor;
let signer: Signer;
let root: string;
let projectId: string;
let planId: string;

beforeAll(async () => {
  ({ db, close } = await openDatabase("memory"));
  folder = await mkdtemp(join(tmpdir(), "planner-results-"));
  me = { kind: "person", id: (await localPerson(db)).id };
  signer = await openSigner(db, me.id, folder);
});
afterAll(async () => {
  await close();
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

/** An approved plan, in a repository with code and a test for two steps. */
async function setUp(at: Database, who: Actor, signs: Signer) {
  root = await mkdtemp(join(folder, "repository-"));
  await promisify(execFile)("git", ["init", "-q", root]);
  projectId = (await createProject(at, who, "P")).id;
  await settings();
  await connectFolder(at, who, projectId, root);
  planId = (await importPlan(at, who, projectId, file, undefined)).id;
  await submitDraft(at, who, planId, 1);
  const [revision] = (await getPlan(at, planId)).revisions;
  await approveAndSave(at, who, signs, revision?.id ?? "");
  await put("a.ts", code(A, "1"));
  await put("b.ts", code(B, "1"));
  await put("a.test.ts", tests(A, B));
}
beforeEach(() => setUp(db, me, signer));

const put = (path: string, text: string) => writeFile(join(root, path), text);
const settings = (testReports?: string[]) =>
  put("planner.json", JSON.stringify({ project: projectId, testReports }));
const code = (id: string, value: string) =>
  `// ${id}\nexport const a = () => ${value};\n`;
const tests = (...ids: string[]) =>
  ids.map((id) => `test("${id}: works", () => {});\n`).join("");

/** A moment that is surely after what was just written to a file. */
const later = (seconds = 5) => new Date(Date.now() + seconds * 1000);
const report = (
  results: Record<string, StepTest["outcome"]>,
  writtenAt = later(),
) => ({
  writtenAt: writtenAt.toISOString(),
  tests: Object.entries(results).map(([id, outcome]) => ({
    name: `${id}: works`,
    outcome,
    ids: [id],
  })),
});
const save = (...reports: ReturnType<typeof report>[]) =>
  saveResults(db, me, projectId, { folder: root, reports });
const step = async (id = A) => (await tracePlan(db, planId)).steps[id];

test("proof.SAVE.3: new results replace those of the steps they name, and keep the others", async () => {
  expect(await save(report({ [A]: "passed", [B]: "passed" }))).toEqual({
    saved: [A, B],
    changed: [],
  });
  expect((await step(A))?.state).toBe("tested");
  await save(report({ [B]: "failed" }));
  expect(await step(A)).toMatchObject({ state: "tested" });
  expect(await step(B)).toMatchObject({
    state: "tagged",
    tests: [{ name: `${B}: works`, outcome: "failed" }],
    outdated: false,
  });
  // Several reports of one run are taken together.
  await save(report({ [A]: "passed" }), report({ [A]: "failed" }));
  expect(await step(A)).toMatchObject({ state: "tagged" });
  expect((await step(A))?.tests).toHaveLength(2);
});

test("proof.SAVE.3: names that are no step of an approved plan are not saved", async () => {
  const none = { saved: [], changed: [] };
  expect(await save(report({ "notifications.ACCESS.99": "passed" }))).toEqual(
    none,
  );
  expect(await save(report({ "other.ACCESS.1": "passed" }))).toEqual(none);
  expect(await save(report({}))).toEqual(none);
});

test("proof.SAVE.4: a step whose code changed after the tests ran is not saved", async () => {
  await utimes(join(root, "a.ts"), later(60), later(60));
  expect(await save(report({ [A]: "passed", [B]: "passed" }))).toEqual({
    saved: [B],
    changed: [A],
  });
  expect(await step(A)).toMatchObject({ state: "tagged", tests: [] });
  expect(await step(B)).toMatchObject({ state: "tested" });
});

test("proof.SAVE.4: results from another copy of the repository are refused", async () => {
  const other = await mkdtemp(join(folder, "copy-"));
  const reports = [report({ [A]: "passed" })];
  await expect(
    saveResults(db, me, projectId, { folder: other, reports }),
  ).rejects.toThrow("is connected to");
  expect((await step())?.tests).toEqual([]);
});

test("proof.STATE.1: only a real change of the code asks for new results", async () => {
  await save(report({ [A]: "passed" }));
  await put("a.ts", `// ${A}\nexport const a = () =>\n  // Why\n  1;\n`);
  expect((await step())?.state).toBe("tested");
  await put("a.ts", code(A, "2"));
  expect(await step()).toMatchObject({ state: "tagged", outdated: true });
  await save(report({ [A]: "passed" }));
  expect(await step()).toMatchObject({ state: "tested", outdated: false });
});

test("proof.STATE.2: a result does not count when no test names the step any more", async () => {
  await save(report({ [A]: "passed", [B]: "passed" }));
  await put("a.test.ts", `// ${A}\n${tests(B)}`);
  expect(await step(A)).toMatchObject({ state: "tagged", outdated: true });
  expect(await step(B)).toMatchObject({ state: "tested" });
});

test("proof.STATE.3: the newer of a saved result and a report file counts", async () => {
  const inFile = async (at: Date, inside = "") => {
    await put(
      "junit.xml",
      `<testsuites><testcase name="${A}: works">${inside}</testcase></testsuites>`,
    );
    await utimes(join(root, "junit.xml"), at, at);
  };
  await settings(["junit.xml"]);
  await inFile(later(5));
  expect(await step()).toMatchObject({ state: "tested", savedAt: null });
  await save(report({ [A]: "failed" }, later(20)));
  expect(await step()).toMatchObject({
    state: "tagged",
    savedAt: expect.any(String),
  });
  await inFile(later(40));
  expect(await step()).toMatchObject({ state: "tested", savedAt: null });
  // An older file does not hide that the saved result is about other code.
  await save(report({ [A]: "passed" }, later(60)));
  await put("a.ts", code(A, "2"));
  expect(await step()).toMatchObject({ state: "tagged", outdated: true });
});

test("proof.KEEP.1: results are still there after a restart, without any report file", async () => {
  const data = join(folder, "data");
  await mkdir(data);
  const first = await openDatabase(data);
  const who: Actor = { kind: "person", id: (await localPerson(first.db)).id };
  await setUp(first.db, who, await openSigner(first.db, who.id, data));
  const reports = [report({ [A]: "passed" })];
  await saveResults(first.db, who, projectId, { folder: root, reports });
  await first.close();
  const again = await openDatabase(data);
  try {
    const { steps } = await tracePlan(again.db, planId);
    expect(steps[A]).toMatchObject({ state: "tested" });
  } finally {
    await again.close();
  }
});

test("proof.NOTE.2: a test note is in the plan file, and a new one has to be approved", async () => {
  const { draft } = await getPlan(db, planId);
  const steps = draft.plan.steps.map((one) =>
    one.id === A
      ? { ...one, test: { how: "Call it twice.", by: "person" as const } }
      : one,
  );
  const plan = { ...draft.plan, steps };
  await saveDraft(db, me, planId, draft.version, plan);
  const changed = await getPlan(db, planId);
  expect(changed.changed).toBe(true);
  await submitDraft(db, me, planId, changed.draft.version);
  const [newest] = (await getPlan(db, planId)).revisions;
  expect(newest).toMatchObject({ number: 2, approvals: [] });
  await approveAndSave(db, me, signer, newest?.id ?? "");
  const saved = await readFile(
    join(root, ".plans", "notifications.yaml"),
    "utf8",
  );
  expect(saved).toContain("how: Call it twice.");
  expect((await tracePlan(db, planId)).saved).toBe(true);
});
