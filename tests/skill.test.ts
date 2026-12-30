import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { MAX_PROPOSED_NODES } from "../packages/schema/src/index.ts";

const read = (path: string) =>
  readFileSync(new URL(`../packages/${path}`, import.meta.url), "utf8");
const skill = read("cli/skills/visual-plan/SKILL.md");
const tools = ["mcp.ts", "agentConnection.ts"].flatMap((file) =>
  [...read(`server/src/${file}`).matchAll(/Tool\(\s*"(\w+)"/g)].map(
    (match) => match[1] ?? "",
  ),
);
const words = skill.replace(/\s+/g, " ");

test("agent.SKILL.1: the skill names every tool, and asks first only for a patch", () => {
  expect(tools.length).toBeGreaterThan(8);
  const allowed = [...skill.matchAll(/mcp__planner__(\w+)/g)].map(
    (match) => match[1],
  );
  expect(allowed.sort()).toEqual(
    tools.filter((tool) => tool !== "declare_patch").sort(),
  );
  for (const tool of tools) expect(skill).toContain(`\`${tool}\``);
});

test("agent.SKILL.2: the skill has the size rules that the server enforces", () => {
  expect(skill).toContain(`at most ${MAX_PROPOSED_NODES} nodes`);
  expect(skill).toContain(
    "A new API, table, queue or permission always needs a plan",
  );
});

test("agent.SKILL.3: changes can be asked for in the chat, but a message approves nothing", () => {
  expect(words).toContain(
    "request in the chat is enough to send a new revision",
  );
  expect(words).toContain("An ordinary chat message never approves a plan");
});

test("proof.SKILL.1: the skill and the README say to save the test results", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  expect(readme).toContain("planner tests reports/junit.xml");
  const build = words.slice(words.indexOf("Before you say it is done"));
  expect(build).toMatch(/Run the tests.*`planner tests <report>`.*`get_plan`/);
});

test("proof.SKILL.2: the skill asks for a test note on every step, and tests built from it", () => {
  expect(words).toMatch(
    /\*\*Test notes\*\*.*Write one for every step.*also when something fails/,
  );
  expect(words).toContain("Build the test from the test note of the step");
});

/** Files, commands and tools that only Claude Code has. */
const ONLY_CLAUDE = /claude|\.mcp\.json|\/mcp\b|settings\.local|PreToolUse/i;

test("agent.SKILL.4: the skill fits every tool, and both copies here are the same", () => {
  // The lines at the top are for the tool, not for the agent. The standard for
  // skills has "allowed-tools", and a tool that does not use it skips it.
  const body = skill.slice(skill.indexOf("---", 3));
  expect(body).not.toMatch(ONLY_CLAUDE);
  expect(body).not.toContain("mcp__");
  expect(skill.match(/^description:.*$/m)?.[0]).not.toMatch(ONLY_CLAUDE);
  const own = new URL(
    "../.claude/skills/visual-plan/SKILL.md",
    import.meta.url,
  );
  expect(readFileSync(own, "utf8")).toBe(skill);
});

test("agent.GUARD.3: no message about a refused edit names what only Claude Code has", () => {
  const files = [
    "server/src/work.ts",
    ...["editCheck", "codex", "opencode", "commit"].map(
      (name) => `cli/src/${name}.ts`,
    ),
    "cli/opencode/planner.js",
  ];
  for (const file of files) {
    const messages = [...read(file).matchAll(/(["`])(?:\\.|(?!\1)[^\\])*\1/g)]
      .map(([text]) => text)
      // The name of the event is the same in Codex, and nobody reads it.
      .filter((text) => text !== '"PreToolUse"');
    expect(messages.length, file).toBeGreaterThan(0);
    for (const text of messages) {
      const shown = text.replace("hookEventName = 'PreToolUse'", "");
      expect(shown, file).not.toMatch(ONLY_CLAUDE);
    }
  }
});

test("agent.CONNECT.6: no guide or skill tells a person to make a token or sign in", () => {
  expect(skill).not.toMatch(/token|sign in|\.env/i);
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  expect(readme).not.toMatch(
    /token create|(make|create|put).{0,20}token|sign(s|ed)? in|--lan/i,
  );
  expect(readme).toContain("Any program on this computer");
});

test("agent.SKILL.5: the plan is shown unchanged, and the form opens only when asked for", () => {
  expect(words).toContain("call `read_plan_text` and show its text unchanged");
  expect(words).toContain(
    "Call `approve_in_chat` only when they ask to approve in the chat",
  );
});
