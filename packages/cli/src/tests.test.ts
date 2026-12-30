import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PlanTrace, PlanView } from "@planner/schema";
import { start } from "@planner/server/start";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import example from "../../../examples/notifications.json" with {
  type: "json",
};
import { ask } from "./local.ts";
import { saveTests } from "./tests.ts";

const A = "notifications.ACCESS.1";
const B = "notifications.ACCESS.2";
let folder: string;
let repo: string;
let server: Awaited<ReturnType<typeof start>>;
let planId: string;

/** Asks for something as the planner page does. */
async function fromPage<T>(method: string, path: string, body?: object) {
  const response = await fetch(`${server.url}/api${path}`, {
    method,
    headers: { origin: server.url, "content-type": "application/json" },
    ...(body && { body: JSON.stringify(body) }),
  });
  return (await response.json()) as T;
}
const put = (path: string, text: string) => writeFile(join(repo, path), text);
const trace = () => fromPage<PlanTrace>("GET", `/plans/${planId}/trace`);
const report = (...cases: string[]) =>
  `<testsuites>${cases.join("")}</testsuites>`;
const passed = (id: string) => `<testcase name="${id}: works"/>`;

// The real planner, with an approved plan in a repository without settings.
beforeAll(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), "planner-tests-")));
  repo = join(folder, "shop");
  await promisify(execFile)("git", ["init", "-q", repo]);
  await mkdir(join(repo, "reports"));
  vi.stubEnv("PLANNER_DATA_DIR", join(folder, "data"));
  server = await start({ folder: join(folder, "data"), port: 0 });
  const { id } = await ask<{ id: string }>("POST", "/projects", { name: "P" });
  await put("planner.json", JSON.stringify({ project: id }));
  await ask("PUT", `/projects/${id}/folder`, { folder: repo });
  const added = await fromPage<{ id: string }>(
    "POST",
    `/projects/${id}/import`,
    { file: { plan: example, comments: [] } },
  );
  planId = added.id;
  await fromPage("POST", `/plans/${planId}/revisions`, { version: 1 });
  const { revisions } = await fromPage<PlanView>("GET", `/plans/${planId}`);
  await fromPage("POST", `/revisions/${revisions[0]?.id}/approvals`);
  await put("a.ts", `// ${A}\nexport const a = () => 1;\n`);
  await put("b.ts", `// ${B}\nexport const b = () => 1;\n`);
  await put("a.test.ts", `test("${A}: works", f);\ntest("${B}: works", f);\n`);
});
afterAll(async () => {
  await server.close();
  vi.unstubAllEnvs();
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

test("proof.SAVE.1: planner tests saves the results without any setting", async () => {
  await put("reports/unit.xml", report(passed(A), passed("no step")));
  await put("reports/page.xml", report(passed(B)));
  const files = ["unit.xml", "page.xml"];
  expect(await saveTests(files, join(repo, "reports"))).toEqual({
    said: ["Saved the test results of 2 steps."],
    complete: true,
  });
  const { steps } = await trace();
  expect([steps[A]?.state, steps[B]?.state]).toEqual(["tested", "tested"]);
  expect(await readFile(join(repo, "planner.json"), "utf8")).not.toContain(
    "testReports",
  );
  // The files are not needed any more.
  await rm(join(repo, "reports", "unit.xml"));
  expect((await trace()).steps[A]?.state).toBe("tested");
});

test("proof.SAVE.2: a missing or a wrong file fails, and nothing is saved", async () => {
  const before = (await trace()).steps[A];
  await put("good.xml", report(`<testcase name="${A}"><failure/></testcase>`));
  await put("bad.xml", "<html></html>");
  await expect(saveTests(["good.xml", "gone.xml"], repo)).rejects.toThrow(
    /no test report at .*gone\.xml/,
  );
  await expect(saveTests(["good.xml", "bad.xml"], repo)).rejects.toThrow(
    /bad\.xml: .*not in the JUnit format/,
  );
  await expect(saveTests(["good.xml"], folder)).rejects.toThrow("planner init");
  vi.stubEnv("PLANNER_DATA_DIR", join(folder, "off"));
  await expect(saveTests(["good.xml"], repo)).rejects.toThrow("is not running");
  vi.stubEnv("PLANNER_DATA_DIR", join(folder, "data"));
  expect((await trace()).steps[A]).toEqual(before);
});

test("proof.SAVE.4: the command names the steps whose code is newer than the report", async () => {
  await put("old.xml", report(passed(A), passed(B)));
  const later = new Date(Date.now() + 60_000);
  await utimes(join(repo, "a.ts"), later, later);
  const { said, complete } = await saveTests(["old.xml"], repo);
  expect(complete).toBe(false);
  expect(said[0]).toBe("Saved the test results of 1 step.");
  expect(said[1]).toContain(`changed after the tests ran: ${A}. Run the tests`);
  await put("none.xml", report(passed("nothing")));
  expect((await saveTests(["none.xml"], repo)).said[0]).toContain(
    "Nothing was saved",
  );
});
