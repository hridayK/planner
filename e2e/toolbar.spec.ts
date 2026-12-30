import { expect, type Page, test } from "@playwright/test";
import { callTool } from "./asProgram.ts";
import {
  fromMenu,
  nodes,
  open,
  openMenu,
  openTab,
  saved,
  shown,
} from "./helpers.ts";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const bar = (page: Page) => page.getByRole("banner");
const tools = (page: Page) => page.getByRole("group", { name: "Canvas tools" });
const details = (page: Page) =>
  page.getByRole("complementary", { name: "Details" });
const glossary = (page: Page) =>
  page.getByRole("complementary", { name: "Glossary" });
const list = (page: Page) =>
  page.getByRole("dialog", { name: "Keyboard shortcuts" });

test("toolbar.BAR.1, toolbar.BAR.2: the bar holds only what to do next, with one filled button", async ({
  page,
}) => {
  await open(page);
  const filled = bar(page).locator(":scope > button.bg-badge");
  await expect(bar(page).getByRole("button")).toHaveText(["", "Submit"]);
  await expect(filled).toHaveText(["Submit"]);
  await button(page, "Submit").click();
  await expect(button(page, "Approve")).toBeVisible();
  await expect(bar(page).getByRole("button")).toHaveText([
    "",
    "Request changes",
    "Approve",
  ]);
  await expect(filled).toHaveText(["Approve"]);
  await expect(bar(page).getByRole("link")).toHaveAccessibleName("All plans");
});

test("toolbar.BAR.3, toolbar.TOOLS.1: text and comparing have one way back, and no canvas tools", async ({
  page,
}) => {
  await open(page);
  await button(page, "Submit").click();
  await tools(page).getByRole("button", { name: "Add node" }).click();
  await expect(nodes(page)).toHaveCount(5);
  await button(page, "Submit").click();
  await expect(page.getByText("Revision 2, not approved")).toBeVisible();
  for (const name of ["Show text", "Compare"]) {
    await fromMenu(page, name);
    await expect(tools(page)).toHaveCount(0);
    await button(page, "Show graph").click();
    await expect(tools(page).getByRole("button")).toHaveCount(4);
  }
});

test("toolbar.BAR.4: no button in the bar breaks over two lines", async ({
  page,
}) => {
  await open(page);
  await button(page, "Submit").click();
  await fromMenu(page, "Show text");
  await expect(button(page, "Show graph")).toBeVisible();
  for (const width of [360, 500, 768, 900, 1024, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const bad = await bar(page)
      .locator(":scope > button")
      .evaluateAll((all) =>
        all
          .map((one) => one.getBoundingClientRect())
          .filter(
            ({ height, left, right }) =>
              height > 40 || left < 0 || right > innerWidth,
          ),
      );
    expect(bad, `${width} pixels`).toEqual([]);
  }
});

test("toolbar.TOOLS.2: every canvas tool has a name, a tooltip and works by keyboard", async ({
  page,
}) => {
  await open(page);
  for (const [name, title] of [
    ["Add node", "Add node (N)"],
    ["Tidy", "Tidy (T)"],
    ["Undo", "Undo (Ctrl+Z)"],
    ["Redo", "Redo (Ctrl+Y)"],
  ] as const) {
    await expect(tools(page).getByRole("button", { name })).toHaveAttribute(
      "title",
      title,
    );
  }
  await button(page, "Add node").press("Enter");
  await expect(nodes(page)).toHaveCount(5);
  await button(page, "Undo").press("Enter");
  await expect(nodes(page)).toHaveCount(4);
  await button(page, "Redo").press("Enter");
  await expect(nodes(page)).toHaveCount(5);
});

test("toolbar.TOOLS.1: the canvas tools never cover the zoom buttons", async ({
  page,
}) => {
  await open(page);
  for (const width of [768, 1000, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const one = await tools(page).boundingBox();
    const two = await page.locator(".react-flow__controls").boundingBox();
    if (!one || !two) throw new Error("One of them is not shown.");
    const apart =
      one.x >= two.x + two.width || one.y + one.height <= two.y || false;
    expect(apart, `${width} pixels`).toBe(true);
  }
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(tools(page)).toHaveCount(0);
});

test("toolbar.TABS.1: switching tabs loses nothing that was typed", async ({
  page,
}) => {
  await open(page);
  await nodes(page).first().click();
  await details(page).getByLabel("New comment").fill("Half a thought");
  await openTab(page, "Glossary");
  await button(page, "Add term").click();
  const term = glossary(page).getByLabel("Term", { exact: true });
  await term.fill("Kafka");
  await page.getByRole("tab", { name: "Glossary" }).press("ArrowLeft");
  await expect(page.getByRole("tab", { name: "Details" })).toBeFocused();
  await expect(details(page).getByLabel("New comment")).toHaveValue(
    "Half a thought",
  );
  await openTab(page, "Glossary");
  await expect(term).toHaveValue("Kafka");
});

test("toolbar.TABS.2: suggested words are counted, also while the panel is closed", async ({
  page,
  baseURL,
}) => {
  await open(page);
  const tab = page.getByRole("tab", { name: "Glossary" });
  await expect(tab).toHaveText("Glossary");
  const id = page.url().split("/").pop();
  const view = await (await page.request.get(`/api/plans/${id}`)).json();
  await callTool(baseURL ?? "", "suggest_term", {
    projectId: view.project.id,
    term: "Kafka",
    meaning: "Stores messages in order.",
  });
  await page.reload();
  await expect(tab).toHaveText("Glossary1");
  await button(page, "Hide side panel").click();
  await button(page, "Show side panel, 1 suggested").click();
  await expect(tab).toBeVisible();
});

test("toolbar.MENU.1: the menu has named groups and closes on Escape or a click outside", async ({
  page,
}) => {
  await open(page);
  const group = (name: string) => page.getByRole("region", { name });
  await openMenu(page);
  await expect(group("View").getByRole("button")).toHaveCount(3);
  await expect(group("Plan").getByRole("button")).toHaveText(["ExportE"]);
  await expect(group("Theme").getByRole("combobox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(group("View")).toBeHidden();
  await openMenu(page);
  await page.getByRole("heading", { level: 1 }).click();
  await expect(group("View")).toBeHidden();
});

test("toolbar.KEYS.1, toolbar.KEYS.4: a plan is reviewed by keyboard, and approving always asks", async ({
  page,
}) => {
  await open(page);
  const questions: string[] = [];
  let answer = false;
  page.on("dialog", (dialog) => {
    questions.push(dialog.message());
    return answer ? dialog.accept() : dialog.dismiss();
  });
  await page.keyboard.press("Shift+A"); // Nothing can be approved yet.
  await page.keyboard.press("r");
  await expect(page.getByLabel("What should change")).toHaveCount(0);
  await page.keyboard.press("Shift+S");
  await expect(page.getByText("Revision 1, not approved")).toBeVisible();
  expect(questions).toEqual([]);

  await page.keyboard.press("r");
  const box = page.getByLabel("What should change in revision 1?");
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("");
  await box.blur();

  await expect(button(page, "Approve")).toBeEnabled();
  await page.keyboard.press("Shift+A");
  await expect.poll(() => questions).toEqual(["Approve revision 1?"]);
  await expect(button(page, "Approve")).toBeEnabled();
  await expect(page.getByText("Revision 1, not approved")).toBeVisible();
  answer = true;
  await page.keyboard.press("Shift+A");
  await expect(page.getByText("Revision 1, approved by You")).toBeVisible();
});

test("toolbar.KEYS.2: the canvas tools have keys", async ({ page }) => {
  await open(page);
  await page.keyboard.press("n");
  await expect(nodes(page)).toHaveCount(5);
  await page.keyboard.press("Control+z");
  await expect(nodes(page)).toHaveCount(4);
  await page.keyboard.press("Control+Shift+z");
  await expect(nodes(page)).toHaveCount(5);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+y");
  await expect(nodes(page)).toHaveCount(5);
  await page.keyboard.press("Control+z");
  await expect(button(page, "Undo")).toBeDisabled();
  await page.keyboard.press("t");
  await expect(button(page, "Undo")).toBeEnabled();
  await saved(page);
});

test("toolbar.KEYS.3: views are switched and the plan exported by keyboard", async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press("g");
  await expect(glossary(page)).toBeVisible();
  await page.keyboard.press("d");
  await expect(details(page)).toBeVisible();
  await page.keyboard.press("v");
  await expect(page.getByRole("main")).toContainText("Rejected: Redis.");
  await page.keyboard.press("n"); // There is no canvas to add it to.
  await page.keyboard.press("v");
  await expect(nodes(page)).toHaveCount(4);

  const changes = page.getByRole("complementary", { name: "Changes" });
  await page.keyboard.press("c"); // There is nothing to compare with yet.
  await expect(changes).toHaveCount(0);
  await button(page, "Submit").click();
  await expect(button(page, "Approve")).toBeVisible();
  await page.keyboard.press("n");
  await expect(page.getByText("Edited since revision 1")).toBeVisible();
  await page.keyboard.press("c");
  await expect(changes).toBeVisible();
  await page.keyboard.press("c");
  await expect(changes).toHaveCount(0);

  const download = page.waitForEvent("download");
  await page.keyboard.press("e");
  expect((await download).suggestedFilename()).toBe("notifications.json");
});

test("toolbar.KEYS.5: keys do nothing while typing or with a menu or dialog open", async ({
  page,
}) => {
  await open(page);
  await nodes(page).first().click();
  const box = details(page).getByLabel("New comment");
  await box.pressSequentially("nvg?");
  await expect(box).toHaveValue("nvg?");
  await box.blur();
  await openMenu(page);
  await page.keyboard.press("n");
  await page.keyboard.press("Escape");
  await fromMenu(page, "Keyboard shortcuts");
  await page.keyboard.press("n");
  await page.keyboard.press("Escape");
  await expect(list(page)).toHaveCount(0);
  await expect(nodes(page)).toHaveCount(4);
  await expect(glossary(page)).toBeHidden();
  await page.keyboard.press("n");
  await expect(nodes(page)).toHaveCount(5);
});

test("toolbar.KEYS.6, toolbar.KEYS.7: the keys are listed, and single keys can be turned off", async ({
  page,
}) => {
  await open(page);
  await expect(button(page, "Submit")).toHaveAttribute(
    "title",
    "Submit (Shift+S)",
  );
  await page.keyboard.press("?");
  await expect(list(page).getByRole("term")).toHaveCount(14);
  await expect(list(page)).toContainText("Shift+A");
  await list(page).getByRole("checkbox").uncheck();
  await list(page).getByRole("button", { name: "Close" }).click();
  await expect(list(page)).toHaveCount(0);

  const off = async () => {
    await expect(button(page, "Tidy")).toHaveAttribute("title", "Tidy");
    await page.keyboard.press("n");
    await page.keyboard.press("?");
    await expect(list(page)).toHaveCount(0);
    await expect(nodes(page)).toHaveCount(4);
  };
  await off();
  await page.reload();
  await shown(page, 4);
  await off();
  await button(page, "Add node").click();
  await expect(nodes(page)).toHaveCount(5);
  await page.keyboard.press("Control+z");
  await expect(nodes(page)).toHaveCount(4);

  await fromMenu(page, "Keyboard shortcuts");
  await list(page).getByRole("checkbox").check();
  await page.keyboard.press("Escape");
  await page.keyboard.press("n");
  await expect(nodes(page)).toHaveCount(5);
});
