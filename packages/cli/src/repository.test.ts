import { execFile } from "node:child_process";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { EditAnswer } from "@planner/schema";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { check } from "./check.ts";
import { beforePatch } from "./codex.ts";
import { findPlanner } from "./connection.ts";
import { checkEdit } from "./editCheck.ts";
import { preEdit } from "./hook.ts";
import { init } from "./init.ts";

const run = promisify(execFile);
const PROJECT = "11111111-2222-4333-8444-555555555555";
let folder: string;
let repo: string;
let server: Server | undefined;
let asked: URL[];

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), "planner-repo-")));
  repo = join(folder, "shop");
  await run("git", ["init", "-q", "-b", "main", repo]);
  vi.stubEnv("PLANNER_DATA_DIR", join(folder, "data"));
  asked = [];
});
afterEach(async () => {
  vi.unstubAllEnvs();
  const open = server;
  server = undefined;
  if (open) await new Promise((resolve) => open.close(resolve));
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

/** Stands in for the running server. The real one is tested in its package. */
async function serve(
  edit: EditAnswer | ((url: URL) => unknown),
  projects: { id: string; name: string }[] = [],
) {
  server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "", "http://127.0.0.1");
    asked.push(url);
    let answer: unknown = { name: "planner" };
    if (url.pathname.endsWith("/may-edit")) {
      answer = typeof edit === "function" ? edit(url) : edit;
    }
    if (url.pathname.endsWith("/projects")) {
      answer = projects;
      if (request.method === "POST") {
        let body = "";
        for await (const part of request) body += part;
        answer = { id: PROJECT, ...JSON.parse(body) };
        projects.push(answer as (typeof projects)[number]);
      }
    }
    response.end(JSON.stringify(answer));
  });
  await new Promise<void>((resolve) => {
    server?.listen(0, "127.0.0.1", resolve);
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await mkdir(join(folder, "data"), { recursive: true });
  await writeFile(
    join(folder, "data", "running.json"),
    JSON.stringify({ pid: process.pid, url, canvas: url, secret: "s" }),
  );
  return url;
}

const connect = () =>
  writeFile(join(repo, "planner.json"), JSON.stringify({ project: PROJECT }));
/** Asks about an edit, and returns the decision and its reason. */
async function edit(file = join(repo, "src", "new", "file.ts")) {
  const answer = await preEdit(
    JSON.stringify({ cwd: repo, tool_input: { file_path: file } }),
  );
  const output = answer?.hookSpecificOutput;
  return output
    ? [output.permissionDecision, output.permissionDecisionReason]
    : null;
}

test("agent.HOOK.1, agent.GUARD.1: an approved plan or a patch raises no objection", async () => {
  await connect();
  await serve({ allowed: true, reason: "" });
  expect(await edit()).toBeNull();
  const query = Object.fromEntries(asked.at(-1)?.searchParams ?? []);
  expect(query).toEqual({ projectId: PROJECT, branch: "main", commit: "none" });
});

test("agent.HOOK.1, agent.GUARD.1: without an approved plan the edit is denied with what to do", async () => {
  await connect();
  await serve({ allowed: false, reason: "Call start_plan." });
  expect(await edit()).toEqual(["deny", "Call start_plan."]);
});

test("agent.HOOK.1, agent.GUARD.1: the person decides when the server is off", async () => {
  await connect();
  const [decision, reason] = (await edit()) ?? [];
  expect(decision).toBe("ask");
  expect(reason).toContain('Start it with "planner start"');
});

test("agent.HOOK.1: the person decides when the answer cannot be known", async () => {
  await serve({ allowed: true, reason: "" });
  expect((await preEdit("not json"))?.hookSpecificOutput).toMatchObject({
    permissionDecision: "ask",
  });
  await writeFile(join(repo, "planner.json"), "{}");
  expect((await edit())?.[0]).toBe("ask");
});

test("agent.HOOK.1: files outside a connected repository are left alone", async () => {
  await serve({ allowed: false, reason: "" });
  expect(await edit()).toBeNull();
  await connect();
  expect(await edit(join(folder, "elsewhere.ts"))).toBeNull();
  expect(asked).toEqual([]);
});

test("agent.GUARD.2: check each checkout once, even for the same project", async () => {
  await connect();
  const other = join(folder, "other");
  await run("git", ["init", "-q", "-b", "other", other]);
  await writeFile(
    join(other, "planner.json"),
    JSON.stringify({ project: PROJECT }),
  );
  await serve((url) => ({
    allowed: url.searchParams.get("branch") === "main",
    reason: "Wait for approval on other.",
  }));
  const paths = [join(repo, "a.ts"), join(repo, "b.ts"), join(other, "c.ts")];
  expect(await checkEdit(paths)).toEqual({
    answer: "refused",
    reason: "Wait for approval on other.",
  });
  expect(
    asked
      .filter((url) => url.pathname.endsWith("/may-edit"))
      .map((url) => url.searchParams.get("branch"))
      .sort(),
  ).toEqual(["main", "other"]);
});

test("agent.GUARD.1: an unreadable project cannot inherit its parent's approval", async () => {
  await connect();
  await serve({ allowed: true, reason: "" });
  await mkdir(join(repo, "nested", "planner.json"), { recursive: true });
  expect((await edit("nested/a.ts"))?.[0]).toBe("ask");
  expect(asked).toEqual([]);
});

async function patch(body: string) {
  const answer = await beforePatch(
    JSON.stringify({
      cwd: repo,
      tool_name: "apply_patch",
      tool_input: { command: `*** Begin Patch\n${body}\n*** End Patch\n` },
    }),
  );
  return answer ? JSON.parse(answer).hookSpecificOutput : null;
}

test("agent.GUARD.1, agent.CODEX.1: an approved patch leaves Codex's own checks in place", async () => {
  await connect();
  await serve({ allowed: true, reason: "" });
  expect(
    await patch(
      [
        "*** Add File: src/a file.ts",
        "+*** Delete File: ../elsewhere.ts",
        "*** Update File: before.ts",
        "*** Move to: after.ts",
        "@@",
        " *** context with stars",
        "-old",
        "+new",
        "*** End of File",
        `*** Delete File: ${join(repo, "unused.ts")}`,
      ].join("\r\n"),
    ),
  ).toBeNull();
  expect(
    asked.filter((url) => url.pathname.endsWith("/may-edit")),
  ).toHaveLength(1);
});

test("agent.GUARD.1, agent.CODEX.2: Codex refuses when the server is off or gives an invalid answer", async () => {
  await connect();
  const edit = "*** Add File: a.ts\n+text";
  expect(await patch(edit)).toMatchObject({
    permissionDecision: "deny",
    permissionDecisionReason: expect.stringContaining("planner start"),
  });
  await serve(() => ({ allowed: "false", reason: "" }));
  expect((await patch(edit)).permissionDecision).toBe("deny");
  expect(
    (await preEdit(JSON.stringify({ cwd: repo })))?.hookSpecificOutput
      .permissionDecision,
  ).toBe("ask");
});

test("agent.GUARD.2, agent.CODEX.1: one refused file blocks the whole patch, including either end of a move", async () => {
  await connect();
  const other = join(repo, "other");
  await run("git", ["init", "-q", "-b", "other", other]);
  await writeFile(
    join(other, "planner.json"),
    JSON.stringify({ project: PROJECT }),
  );
  await serve((url) =>
    url.searchParams.get("branch") === "main"
      ? { allowed: true, reason: "" }
      : { allowed: false, reason: "Share the link and stop." },
  );
  for (const operation of [
    "*** Delete File: other/a.ts",
    "*** Add File: other/a.ts\n+new",
    "*** Update File: a.ts\n*** Move to: other/a.ts\n@@\n-old\n+new",
    "*** Update File: other/a.ts\n*** Move to: a.ts\n@@\n-old\n+new",
  ]) {
    expect(await patch(`*** Add File: b.ts\n+ok\n${operation}`)).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "Share the link and stop.",
    });
  }
});

test("agent.GUARD.2: adding through a directory link also checks the target project", async () => {
  await connect();
  const outside = join(folder, "outside");
  await run("git", ["init", "-q", "-b", "other", outside]);
  await writeFile(
    join(outside, "planner.json"),
    JSON.stringify({ project: PROJECT }),
  );
  await serve((url) => ({
    allowed: url.searchParams.get("branch") === "main",
    reason: "Wait for approval on other.",
  }));
  await symlink(outside, join(repo, "link"), "junction");
  const answer = await patch("*** Add File: link/new/a.ts\n+text");
  expect(answer).toMatchObject({
    permissionDecision: "deny",
    permissionDecisionReason: "Wait for approval on other.",
  });
});

test("agent.CODEX.2: malformed headers and incomplete hunks are refused before checking approval", async () => {
  await connect();
  await serve({ allowed: true, reason: "" });
  for (const body of [
    "*** Move to: orphan.ts",
    "*** Update File: a.ts\n@@",
    "*** Add File: a.ts\n+ok\n*** Begin Patch\n*** Delete File: b.ts",
    "*** Add File: a.ts\n+ok\n*** Unknown: b.ts",
  ]) {
    expect((await patch(body))?.permissionDecision).toBe("deny");
  }
  expect(asked).toEqual([]);
});

const files = [
  "planner.json",
  ".mcp.json",
  ".claude/settings.local.json",
  ".claude/skills/visual-plan/SKILL.md",
];
const readAll = () =>
  Promise.all(files.map((file) => readFile(join(repo, file), "utf8")));

const connection = { type: "stdio", command: "planner", args: ["mcp"] };

test("agent.INIT.1: a second run changes nothing", async () => {
  await serve({ allowed: true, reason: "" });
  const said = await init(repo);
  expect(said.filter((line) => line.startsWith("Added"))).toHaveLength(4);
  const first = await readAll();
  expect(JSON.parse(first[0] ?? "")).toEqual({ project: PROJECT });
  expect(JSON.parse(first[1] ?? "")).toEqual({
    mcpServers: { planner: connection },
  });
  const again = await init(join(repo, ".claude"));
  expect(again.filter((line) => line.startsWith("Kept"))).toHaveLength(4);
  expect(await readAll()).toEqual(first);
});

test("agent.INIT.1: settings that are already there stay", async () => {
  await serve({ allowed: true, reason: "" });
  const other = { matcher: "Bash", hooks: [{ type: "command", command: "x" }] };
  await mkdir(join(repo, ".claude", "skills", "visual-plan"), {
    recursive: true,
  });
  await writeFile(
    join(repo, ".claude", "settings.local.json"),
    JSON.stringify({ model: "m", hooks: { PreToolUse: [other], Stop: [] } }),
  );
  await writeFile(
    join(repo, ".mcp.json"),
    '{\n\t"mcpServers": {\n\t\t"mine": { "command": "x" }\n\t}\n}\n',
  );
  await writeFile(join(repo, ...(files[3] ?? "").split("/")), "My own skill.");
  const said = (await init(repo)).join("\n");
  const [, mcp = "", settings = "", skill] = await readAll();
  expect(JSON.parse(mcp).mcpServers.mine).toEqual({ command: "x" });
  expect(JSON.parse(mcp).mcpServers.planner).toEqual(connection);
  expect(mcp).toContain('\n\t"mcpServers"');
  expect(JSON.parse(settings)).toMatchObject({
    model: "m",
    hooks: { Stop: [] },
  });
  expect(JSON.parse(settings).hooks.PreToolUse).toEqual([
    other,
    expect.objectContaining({ matcher: "Edit|Write|NotebookEdit" }),
  ]);
  expect(skill).toBe("My own skill.");
  expect(said).toContain("differs from the one");
  // agent.CONNECT.6: there is nothing to sign in with.
  expect(said).not.toMatch(/token|sign in/i);
});

test("agent.CONNECT.1: the planner is found without a token, or it says what to do", async () => {
  await expect(findPlanner()).rejects.toThrow('start it with "planner start"');
  const url = await serve({ allowed: true, reason: "" });
  expect(await findPlanner()).toEqual({ url, secret: "s" });
});

test("agent.TOKEN.4: init replaces the connection it made earlier, but not a changed one", async () => {
  await serve({ allowed: true, reason: "" });
  const old = {
    type: "http",
    url: "http://127.0.0.1:4400/mcp",
    headers: { Authorization: `Bearer \${PLANNER_TOKEN}` },
  };
  const after = async (planner: object) => {
    const text = JSON.stringify({ mcpServers: { planner } });
    await writeFile(join(repo, ".mcp.json"), text);
    const said = (await init(repo)).join("\n");
    const [, mcp = ""] = await readAll();
    return { said, planner: JSON.parse(mcp).mcpServers.planner };
  };
  const headersHelper = "planner hook mcp-headers || echo {}";
  for (const earlier of [old, { ...old, headersHelper }]) {
    const { said, planner } = await after(earlier);
    expect(planner).toEqual(connection);
    expect(said).not.toContain("was kept");
  }
  for (const mine of [
    { ...old, headers: { Authorization: `Bearer \${OTHER}` } },
    { ...old, url: "https://planner.example/mcp" },
    { ...old, headersHelper: "my-own" },
    { ...old, timeout: 5000 },
    { ...connection, env: { A: "1" } },
  ]) {
    const { said, planner } = await after(mine);
    expect(planner).toEqual(mine);
    expect(said).toContain(`"planner": ${JSON.stringify(connection)}`);
  }
});

test("agent.INIT.1: a file it cannot read stops everything", async () => {
  await serve({ allowed: true, reason: "" });
  await writeFile(join(repo, ".mcp.json"), "{ // a comment\n}");
  await expect(init(repo)).rejects.toThrow(
    /\.mcp\.json cannot be changed safely: it has comments\. Nothing was changed/,
  );
  expect(asked.some((url) => url.pathname.endsWith("/projects"))).toBe(false);
  await expect(readAll()).rejects.toThrow("ENOENT");
  await expect(init(folder)).rejects.toThrow("not in a Git repository");
});

const codexFiles = [
  ".codex/config.toml",
  ".codex/hooks.json",
  ".agents/skills/visual-plan/SKILL.md",
];
const textAt = (file: string) => readFile(join(repo, file), "utf8");

test("agent.SKILL.4, agent.CODEX.3: selected tools share one skill and one project in either order", async () => {
  await serve({ allowed: true, reason: "" }, [
    { id: PROJECT, name: "Existing" },
  ]);
  await init(repo, { project: "Existing", for: ["codex", "claude"] });
  const paths = [...files, ...codexFiles];
  const first = await Promise.all(paths.map(textAt));
  expect(JSON.parse(first[0] ?? "")).toEqual({ project: PROJECT });
  expect(first[6]).toContain("name: visual-plan");
  expect(first[6]).toBe(first[3]);
  const again = await init(join(repo, ".codex"), {
    for: ["claude", "codex", "claude"],
  });
  expect(again.filter((line) => line.startsWith("Kept"))).toHaveLength(7);
  expect(await Promise.all(paths.map(textAt))).toEqual(first);
});

test("agent.TOOLS.2: Codex setup keeps comments, other connections, hooks and a customized skill", async () => {
  await connect();
  const config =
    '# [mcp_servers.planner]\r\n[mcp_servers.docs]\r\nurl = "https://example.org/#ref" # keep';
  const other = {
    matcher: "^apply_patch$",
    hooks: [{ type: "command", command: "audit" }],
  };
  const hooks = { hooks: { PreToolUse: [other], Stop: [other] } };
  await mkdir(join(repo, ".codex"));
  await mkdir(join(repo, ".agents/skills/visual-plan"), { recursive: true });
  await writeFile(join(repo, ".codex/config.toml"), config);
  await writeFile(join(repo, ".codex/hooks.json"), JSON.stringify(hooks));
  await writeFile(join(repo, ".agents/skills/visual-plan/SKILL.md"), "Custom");
  const said = await init(repo, { for: ["codex"] });
  const after = await Promise.all(codexFiles.map(textAt));
  expect(after[0]).toBe(
    config +
      '\r\n\r\n[mcp_servers.planner]\r\ncommand = "planner"\r\nargs = ["mcp"]\r\n',
  );
  expect(JSON.parse(after[1] ?? "")).toEqual({
    hooks: {
      Stop: [other],
      PreToolUse: [other, expect.objectContaining({ matcher: "apply_patch" })],
    },
  });
  expect(after[2]).toBe("Custom");
  expect(said.join(" ")).toContain("differs from the one");
  await init(repo, { for: ["codex"] });
  expect(await Promise.all(codexFiles.map(textAt))).toEqual(after);
});

test("agent.TOOLS.2: the manual Codex settings are recognized without reformatting", async () => {
  await connect();
  await mkdir(join(repo, ".codex"));
  const config =
    "[mcp_servers.planner] # ours\nargs = [\n 'mcp', # transport\n]\ncommand = 'planner'\nstartup_timeout_sec = 20";
  await writeFile(join(repo, ".codex/config.toml"), config);
  await init(repo, { for: ["codex"] });
  expect(await textAt(".codex/config.toml")).toBe(config);
});

test.each([
  ["config.toml", 'instructions = """unclosed', "[mcp_servers.planner]"],
  ["hooks.json", "{ // keep this comment\n}", "planner hook codex"],
  ["hooks.json", '{"hooks":{"PreToolUse":{}}}', "planner hook codex"],
  [
    "hooks.json",
    '{"hooks":{"PreToolUse":[{"matcher":"other","hooks":[{"command":"planner hook codex"},{"command":"audit"}]}]}}',
    "planner hook codex",
  ],
])(
  "agent.TOOLS.2: unsafe %s (%#) prints manual settings and changes nothing",
  async (name, original, snippet) => {
    await serve({ allowed: true, reason: "" });
    await mkdir(join(repo, ".codex"));
    const path = join(repo, ".codex", name);
    await writeFile(path, original);
    await expect(init(repo, { for: ["claude", "codex"] })).rejects.toThrow(
      snippet,
    );
    expect(asked).toEqual([]);
    expect(await readFile(path, "utf8")).toBe(original);
    for (const file of [...files, ...codexFiles].filter(
      (file) => !file.endsWith(name),
    )) {
      await expect(textAt(file)).rejects.toMatchObject({ code: "ENOENT" });
    }
  },
);

test("agent.TOOLS.2: a linked settings directory cannot affect another setup", async () => {
  await connect();
  await symlink(folder, join(repo, ".codex"), "junction");

  await expect(init(repo, { for: ["codex"] })).rejects.toThrow("links");
  await expect(readFile(join(folder, "config.toml"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await init(repo);
  expect(await readAll()).toHaveLength(4);
});

test("agent.TOOLS.2: installing a hook cannot overwrite a linked settings file", async () => {
  const outside = join(folder, "mine.json");
  await writeFile(outside, "{}");
  await mkdir(join(repo, ".codex"));
  await link(outside, join(repo, ".codex/hooks.json"));
  await expect(init(repo, { for: ["codex"] })).rejects.toThrow("links");
  expect(await readFile(outside, "utf8")).toBe("{}");
  expect(asked).toEqual([]);
});

test("agent.TOOLS.2: updating a Codex group keeps other handlers in the same order", async () => {
  await connect();
  await mkdir(join(repo, ".codex"));
  const audit = { type: "command", command: "audit" };
  const prior = { type: "command", command: "planner hook codex" };
  const group = {
    matcher: "apply_patch",
    hooks: [audit, prior],
    description: "Project checks",
  };
  await writeFile(
    join(repo, ".codex/hooks.json"),
    JSON.stringify({ hooks: { PreToolUse: [group] } }),
  );
  await init(repo, { for: ["codex"] });
  const installed = await textAt(".codex/hooks.json");
  expect(JSON.parse(installed).hooks.PreToolUse).toEqual([
    {
      ...group,
      hooks: [audit, expect.objectContaining({ onFailure: "block" })],
    },
  ]);
  await init(repo, { for: ["codex"] });
  expect(await textAt(".codex/hooks.json")).toBe(installed);
});

test("agent.INIT.1: an existing project is used only when it is named", async () => {
  const id = "99999999-2222-4333-8444-555555555555";
  await serve({ allowed: true, reason: "" }, [{ id, name: "Shop" }]);
  await expect(init(repo)).rejects.toThrow('add --project "shop"');
  await expect(init(repo, { project: "nothing" })).rejects.toThrow(
    "no project called",
  );
  await init(repo, { project: "shop" });
  expect(JSON.parse((await readAll())[0] ?? "")).toEqual({ project: id });
});

test("trace.EXPORT.1: init says where approved plans are saved", async () => {
  await serve({ allowed: true, reason: "" });
  await init(repo);
  expect(asked.map((url) => url.pathname)).toContain(
    `/api/local/projects/${PROJECT}/folder`,
  );
});

test("trace.CHECK.1: the check runs without a server", async () => {
  const said = vi.spyOn(console, "log").mockImplementation(() => {});
  const summary = join(folder, "summary.md");
  expect(await check(repo, { summary })).toBe(true);
  expect(said.mock.calls.join()).toContain("nothing to check");
  expect(await readFile(summary, "utf8")).toContain("There are no plans yet.");
  await mkdir(join(repo, ".plans"));
  await writeFile(join(repo, ".plans", "pay.yaml"), "nothing");
  expect(await check(join(repo, ".plans"), {})).toBe(false);
  await expect(check(folder, {})).rejects.toThrow("not in a Git repository");
  expect(asked).toEqual([]);
  said.mockRestore();
});

test("agent.INIT.1: a clone registers its project on this computer", async () => {
  const projects: { id: string; name: string }[] = [];
  await serve({ allowed: true, reason: "" }, projects);
  await connect();
  await init(repo);
  expect(projects).toEqual([{ id: PROJECT, name: "shop" }]);
});
