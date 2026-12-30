import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import example from "../examples/notifications.json" with { type: "json" };
import { connectFolder, saveResults } from "./asProgram.ts";
import { fromMenu, newProject, nodes, open, saved, shown } from "./helpers.ts";
import { fromPage } from "./places.ts";

let root: string;
test.beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "planner-proof-"));
  execFileSync("git", ["init", "-q", root]);
});
test.afterEach(() => rm(root, { recursive: true, force: true }));

const put = (path: string, text: string) => writeFile(join(root, path), text);
const id = (name: string) => `notifications.${name}`;
const TESTED = id("ACCESS.1");
const BY_HAND = id("ACCESS.2");
const FAILING = id("PUBLISH.1");
const BARE = id("PUBLISH.2");
const NOTES: Record<string, { how: string; by: string }> = {
  [TESTED]: { how: "Call it with each role.", by: "test" },
  [BY_HAND]: { how: "Look at the message on a phone.", by: "person" },
  [FAILING]: { how: "Send two messages at once.", by: "test" },
};

/** Opens the example with test notes, approved, with code and saved results. */
async function openTested(page: Page, baseURL = "") {
  const project = await newProject(page);
  await put("planner.json", JSON.stringify({ project }));
  await connectFolder(baseURL, project, root);
  const steps = example.steps.map((step) => ({
    ...step,
    ...(NOTES[step.id] && { test: NOTES[step.id] }),
  }));
  const request = async (path: string, data?: object) =>
    (await page.request.post(path, { data, headers: fromPage })).json();
  const plan = await request(`/api/projects/${project}/import`, {
    file: { plan: { ...example, steps }, comments: [] },
  });
  const made = await request(`/api/plans/${plan.id}/revisions`, { version: 1 });
  await request(`/api/revisions/${made.id}/approvals`);
  const ids = [TESTED, BY_HAND, FAILING];
  await put(
    "code.ts",
    ids
      .map((one, at) => `// ${one}\nexport const a${at} = () => 1;\n`)
      .join(""),
  );
  await put(
    "code.test.ts",
    ids.map((one) => `test("${one}: works", () => {});\n`).join(""),
  );
  await saveResults(baseURL, project, root, {
    [TESTED]: "passed",
    [BY_HAND]: "passed",
    [FAILING]: "failed",
  });
  await page.goto(`/plans/${plan.id}`);
  await shown(page, example.nodes.length);
}

const all = example.steps.filter((step) => !step.retired).length;

test("proof.VIEW.1, proof.VIEW.2, proof.VIEW.3, proof.VIEW.4: the test plan shows how each step is tested and what is missing, with the keyboard alone", async ({
  page,
  baseURL,
}) => {
  await openTested(page, baseURL);
  await page.getByRole("button", { name: "More", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Test plan" }).focus();
  await page.keyboard.press("Enter");
  const view = page.getByRole("main", { name: "Test plan" });
  await expect(view).toContainText(`1 of ${all} steps are tested or accepted.`);
  const rows = view
    .getByRole("listitem")
    .filter({ has: page.getByRole("button") });
  await expect(rows).toHaveCount(all);
  const row = (step: string) => rows.filter({ hasText: step });
  for (const node of example.nodes) {
    const part = view.getByRole("region", { name: node.title, exact: true });
    const own = example.steps.filter((step) => step.nodeId === node.id);
    await expect(part.getByRole("button")).toHaveCount(own.length);
  }
  await expect(row(TESTED)).toContainText("Call it with each role.");
  await expect(row(TESTED)).toContainText("An automatic test");
  await expect(row(TESTED)).toContainText(`Passed: ${TESTED}: works`);
  await expect(row(TESTED)).toContainText("Tested");
  await expect(row(TESTED)).not.toContainText("Missing:");
  await expect(row(BY_HAND)).toContainText("A person");
  await expect(row(BY_HAND)).toContainText("Not accepted by a person yet");
  await expect(row(FAILING)).toContainText("Missing: A test fails");
  await expect(row(BARE)).toContainText("Missing: No test note. No test");

  await page.getByRole("checkbox", { name: /miss something/ }).focus();
  await page.keyboard.press("Space");
  await expect(rows).toHaveCount(all - 1);
  await expect(row(TESTED)).toHaveCount(0);

  await row(FAILING).getByRole("button").focus();
  await page.keyboard.press("Enter");
  const onCanvas = page.locator(`[data-step="${FAILING}"]`);
  await expect(onCanvas).toBeInViewport();
  await expect(onCanvas.getByRole("button", { name: FAILING })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("proof.VIEW.4: the test plan fits in a window 320 pixels wide", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openTested(page, baseURL);
  await fromMenu(page, "Test plan");
  const view = page.getByRole("main", { name: "Test plan" });
  await expect(view.getByText(BARE)).toBeAttached();
  const tooWide = await view.evaluate((main) =>
    [main, ...main.querySelectorAll("*")]
      .filter((one) => one.getBoundingClientRect().right > innerWidth)
      .map((one) => one.outerHTML.slice(0, 80)),
  );
  expect(tooWide).toEqual([]);
  expect(await view.evaluate((main) => main.scrollWidth)).toBeLessThanOrEqual(
    320,
  );
});

test("proof.SHOW.1, proof.SHOW.2: a part counts its finished steps, and a step lists its saved tests", async ({
  page,
  baseURL,
}) => {
  await openTested(page, baseURL);
  const api = example.steps.filter((step) => step.nodeId === "api").length;
  await expect(
    nodes(page).filter({ hasText: `1 of ${api} tested or accepted` }),
  ).toHaveCount(1);
  await expect(page.getByText("proven")).toHaveCount(0);
  const outline = page.getByRole("navigation", { name: "Outline" });
  await outline.getByRole("button", { name: FAILING }).click();
  const built = page.getByRole("region", { name: "Code" });
  await expect(built).toContainText(`Failed: ${FAILING}: works`);
  await expect(built).toContainText(/Saved .*\d{4}/);

  await put("code.ts", `// ${TESTED}\nexport const a0 = () => 2;\n`);
  await page.reload();
  await shown(page, example.nodes.length);
  await outline.getByRole("button", { name: TESTED }).click();
  await expect(built).toContainText("Tagged");
  await expect(built).toContainText("this no longer counts");
});

test("proof.NOTE.1: a person writes a test note on the canvas", async ({
  page,
}) => {
  await open(page);
  const outline = page.getByRole("navigation", { name: "Outline" });
  await outline.getByRole("button", { name: TESTED }).click();
  const how = page.getByLabel("How to test it");
  await expect(page.getByLabel("Tested by")).toHaveCount(0);
  await how.fill("Call it twice.");
  await how.blur();
  await page.getByLabel("Tested by").selectOption("A person");
  await saved(page);
  await page.reload();
  await shown(page, example.nodes.length);
  await fromMenu(page, "Test plan");
  const view = page.getByRole("main", { name: "Test plan" });
  await expect(view).toContainText("How to test it · A person");
  await expect(view).toContainText("Call it twice.");
});
