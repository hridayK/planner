import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { beforePatch, codexHook } from "./codex.ts";
import { beforeCommit } from "./commit.ts";
import { doctor } from "./doctor.ts";
import { preEdit } from "./hook.ts";
import { init } from "./init.ts";
import { beforeTool } from "./opencode.ts";
import { filesInPatch } from "./patch.ts";

const run = promisify(execFile);
const bin = fileURLToPath(new URL("./bin.ts", import.meta.url));
const plugin = new URL("../opencode/planner.js", import.meta.url).href;
const onWindows = process.platform === "win32";
const SHOP = "11111111-2222-4333-8444-555555555555";
const BANK = "99999999-2222-4333-8444-555555555555";
const SECRET = "secret-of-the-running-planner";
const WHY = 'There is no approved plan for "café". Call start_plan.';

let folder: string;
let repo: string;
let server: Server | undefined;
/** The projects whose branch may be edited. */
let approved: string[];

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), "planner-tools-")));
  repo = join(folder, "shop");
  await run("git", ["init", "-q", "-b", "main", repo]);
  await connect(repo, SHOP);
  approved = [];
  vi.stubEnv("PLANNER_DATA_DIR", join(folder, "data"));
  // This computer can have another planner command, which must not be used.
  const path = (process.env.PATH ?? "")
    .split(delimiter)
    .filter((at) => at && !existsSync(join(at, "planner")))
    .filter((at) => !existsSync(join(at, "planner.bat")));
  vi.stubEnv("PATH", path.join(delimiter));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await stop();
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

const connect = (root: string, project: string) =>
  writeFile(join(root, "planner.json"), JSON.stringify({ project }));
const read = (file: string) => readFile(join(repo, file), "utf8");
async function write(file: string, text: string) {
  await mkdir(dirname(join(repo, file)), { recursive: true });
  await writeFile(join(repo, file), text);
}

/** Stands in for the running planner. The real one has its own tests. */
async function serve() {
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "", "http://127.0.0.1");
    let answer: unknown = { name: "planner" };
    if (url.pathname.endsWith("/projects")) answer = [{ id: SHOP, name: "s" }];
    if (url.pathname === `/api/local/projects/${SHOP}/folder`)
      answer = { folder: repo };
    if (url.pathname.endsWith("/may-edit")) {
      const allowed = approved.includes(
        url.searchParams.get("projectId") ?? "",
      );
      answer = { allowed, reason: allowed ? "" : WHY };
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
    JSON.stringify({ pid: process.pid, url, canvas: url, secret: SECRET }),
  );
}
async function stop() {
  const open = server;
  server = undefined;
  if (!open) return;
  open.closeAllConnections();
  await new Promise((resolve) => open.close(resolve));
}

/** Puts a planner command in the PATH, as the README tells people to. */
async function addCommand(script?: string) {
  const at = join(folder, "bin");
  await mkdir(at, { recursive: true });
  const file = script ?? bin;
  if (onWindows) {
    await writeFile(
      join(at, "planner.bat"),
      `@echo off\r\n"${process.execPath}" "${file}" %*\r\n`,
    );
  } else {
    await writeFile(
      join(at, "planner"),
      `#!/bin/sh\nexec "${process.execPath}" "${file}" "$@"\n`,
    );
    await chmod(join(at, "planner"), 0o755);
  }
  vi.stubEnv("PATH", `${at}${delimiter}${process.env.PATH}`);
}

const patch = (...lines: string[]) =>
  ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
const update = patch("*** Update File: src/a.ts", "@@", "-a", "+b");
const codexCall = (command: unknown, cwd = repo) =>
  JSON.stringify({ cwd, tool_name: "apply_patch", tool_input: { command } });
const reasonIn = (answer: string | null) => {
  if (!answer) return null;
  const { permissionDecision, permissionDecisionReason } =
    JSON.parse(answer).hookSpecificOutput;
  return `${permissionDecision}: ${permissionDecisionReason}`;
};

/** Every adapter, as one question about a file in the repository. */
const adapters: [string, "ask" | "refuse", () => Promise<string | null>][] = [
  [
    "Claude Code",
    "ask",
    async () => {
      const file_path = join(repo, "src", "a.ts");
      const answer = await preEdit(
        JSON.stringify({ tool_input: { file_path } }),
      );
      return answer && reasonIn(JSON.stringify(answer));
    },
  ],
  [
    "Codex",
    "refuse",
    async () => reasonIn(await beforePatch(codexCall(update))),
  ],
  [
    "OpenCode",
    "refuse",
    async () => {
      const input = { path: "src/a.ts" };
      const answer = await beforeTool(JSON.stringify({ folder: repo, input }));
      return answer.allowed ? null : `deny: ${answer.reason}`;
    },
  ],
  [
    "The commit check",
    "refuse",
    async () => {
      const reason = await beforeCommit(repo);
      return reason && `deny: ${reason}`;
    },
  ],
];

test.each(adapters)(
  "agent.GUARD.1: %s knows allowed, refused and planner not running",
  async (_name, whenOff, ask) => {
    const off = await ask();
    expect(off).toContain(whenOff === "ask" ? "ask: " : "deny: ");
    expect(off).toContain('Start it with "planner start"');
    await serve();
    expect(await ask()).toContain(WHY);
    expect(await ask()).toContain("deny: ");
    approved = [SHOP];
    expect(await ask()).toBeNull();
  },
);

test("agent.GUARD.2: every file of a patch is found, also a moved or deleted one", () => {
  expect(
    filesInPatch(
      patch(
        "*** Environment ID: one",
        "*** Add File: new file.ts",
        "+*** Delete File: only-text.ts",
        "*** Update File: old.ts",
        "*** Move to: C:\\far\\moved.ts",
        "@@ here",
        " *** a line with stars",
        "-a",
        "+b",
        "*** End of File",
        "*** Delete File: gone.ts",
      ).replaceAll("\n", "\r\n"),
    ),
  ).toEqual(["new file.ts", "old.ts", "C:\\far\\moved.ts", "gone.ts"]);
  for (const unreadable of [
    "",
    "just text",
    patch(),
    patch("*** Add File: "),
    patch("*** Update File: a.ts", "*** Copy to: b.ts"),
    "*** Begin Patch\n*** Add File: a.ts\n+a",
  ]) {
    expect(filesInPatch(unreadable), unreadable).toBeNull();
  }
});

test("agent.GUARD.2: one file that may not be edited refuses the whole edit", async () => {
  const bank = join(folder, "bank");
  await run("git", ["init", "-q", "-b", "main", bank]);
  await connect(bank, BANK);
  await serve();
  approved = [SHOP];
  const ask = async (...lines: string[]) =>
    reasonIn(
      await beforePatch(
        codexCall(patch("*** Add File: ok.ts", "+a", ...lines)),
      ),
    );
  expect(await ask()).toBeNull();
  expect(await ask("*** Delete File: ../notes.txt")).toBeNull();
  for (const lines of [
    ["*** Delete File: ../bank/a.ts"],
    ["*** Update File: a.ts", "*** Move to: ../bank/a.ts"],
    ["*** Update File: ../bank/a.ts", "*** Move to: a.ts"],
  ]) {
    expect(await ask(...lines), lines.join()).toContain(WHY);
    const input = { patchText: patch(...lines) };
    expect(
      await beforeTool(JSON.stringify({ folder: repo, input })),
    ).toMatchObject({ allowed: false, reason: WHY });
  }
});

test("agent.CODEX.2: a patch that cannot be read is refused", async () => {
  await serve();
  approved = [SHOP];
  for (const input of [
    "not json",
    "null",
    "{}",
    codexCall(undefined),
    codexCall(["apply_patch", update]),
    codexCall("rm -rf src"),
    JSON.stringify({ tool_input: { command: update } }),
  ]) {
    expect(reasonIn(await beforePatch(input)), input).toContain(
      "deny: The patch could not be read",
    );
  }
});

/** Runs the hook in each shell that Codex can use on this computer. */
function inShells(input: string): Promise<{ shell: string; output: string }[]> {
  const { command, commandWindows } = codexHook;
  const shells: [string, string[]][] = onWindows
    ? [
        ["cmd.exe", ["/C", `"${commandWindows}"`]],
        ["powershell.exe", ["-NoProfile", "-Command", commandWindows]],
      ]
    : [["/bin/sh", ["-c", command]]];
  return Promise.all(
    shells.map(
      ([shell, args]) =>
        new Promise<{ shell: string; output: string }>((resolve, reject) => {
          const hook = spawn(shell, args, {
            cwd: repo,
            windowsVerbatimArguments: shell === "cmd.exe",
          });
          let output = "";
          hook.stdout.on("data", (data) => {
            output += data;
          });
          hook.on("error", reject);
          hook.on("close", () => resolve({ shell, output: output.trim() }));
          hook.stdin.on("error", () => {});
          hook.stdin.end(input);
        }),
    ),
  );
}

test("agent.CODEX.1, agent.CODEX.2: the hook that Codex runs refuses without a plan, and without a planner command", async () => {
  await serve();
  for (const { shell, output } of await inShells(codexCall(update))) {
    expect(reasonIn(output), shell).toContain("command was not found");
  }
  await addCommand();
  for (const { shell, output } of await inShells(codexCall(update))) {
    expect(reasonIn(output), shell).toBe(`deny: ${WHY}`);
  }
  approved = [SHOP];
  for (const { shell, output } of await inShells(codexCall(update))) {
    expect(output, shell).toBe("");
  }
  // Codex lets an edit through when a hook fails, unless this is there.
  expect(codexHook.onFailure).toBe("block");
});

/** Loads the plugin as OpenCode does, and returns its check. */
async function loadPlugin() {
  const { default: loaded } = await import(plugin);
  let before = async (_event: { tool: string; input: unknown }) => {};
  await loaded.setup({
    location: { directory: repo },
    tool: {
      hook: async (name: string, check: typeof before) => {
        expect(name).toBe("execute.before");
        before = check;
      },
    },
  });
  return (tool: string) =>
    before({
      tool,
      input:
        tool === "patch"
          ? { patchText: update }
          : { path: "src/a.ts", content: "é" },
    });
}

test("agent.OPENCODE.1: the plugin stops edit, write and patch without an approved plan", async () => {
  await serve();
  await addCommand();
  const before = await loadPlugin();
  const edits = ["edit", "write", "patch"];
  await Promise.all(
    edits.map((tool) => expect(before(tool), tool).rejects.toThrow(WHY)),
  );
  await expect(before("read")).resolves.toBeUndefined();
  approved = [SHOP];
  await Promise.all(
    edits.map((tool) => expect(before(tool), tool).resolves.toBeUndefined()),
  );
});

test("agent.OPENCODE.2: the plugin stops the edit when the planner is off, or its command fails", async () => {
  const before = await loadPlugin();
  await expect(before("write")).rejects.toThrow("command was not found");
  await addCommand();
  await expect(before("write")).rejects.toThrow('"planner start"');
  // An answer from a command that then fails is not trusted either.
  const broken = join(folder, "broken.mjs");
  await writeFile(broken, 'console.log(`{"allowed":true}`); process.exit(3);');
  await addCommand(broken);
  await expect(before("write")).rejects.toThrow("command was not found");
  for (const input of ["", "null", "{}", '{"folder":"/x","input":{}}']) {
    expect((await beforeTool(input)).allowed, input).toBe(false);
  }
});

const allFiles = [
  ".mcp.json",
  ".claude/settings.local.json",
  ".claude/skills/visual-plan/SKILL.md",
  ".codex/config.toml",
  ".codex/hooks.json",
  "opencode.json",
  ".opencode/plugins/planner.js",
  ".agents/skills/visual-plan/SKILL.md",
  "AGENTS.md",
];
const present = () => allFiles.filter((file) => existsSync(join(repo, file)));

test("agent.TOOLS.1: only the chosen tools are set up, and a second run changes nothing", async () => {
  await serve();
  const [claude, codex] = [allFiles.slice(0, 3), allFiles.slice(3, 5)];
  const [opencode, shared] = [allFiles.slice(5, 7), allFiles.slice(7, 8)];
  await init(repo, { for: ["codex"] });
  expect(present()).toEqual([...codex, ...shared]);
  await init(repo, { for: ["opencode"] });
  expect(present()).toEqual([...codex, ...opencode, ...shared]);
  await init(repo);
  expect(present()).toEqual([...claude, ...codex, ...opencode, ...shared]);

  const texts = await Promise.all(present().map(read));
  const again = await init(repo, { for: ["claude", "codex", "opencode"] });
  expect(again.filter((line) => /^(Added|Changed)/.test(line))).toEqual([]);
  expect(await Promise.all(present().map(read))).toEqual(texts);
  expect(JSON.parse(await read("opencode.json")).mcp.servers.planner).toEqual({
    type: "local",
    command: ["planner", "mcp"],
  });
  // These can be committed, so they hold no path of this computer.
  for (const file of [...codex, ...opencode]) {
    expect(await read(file)).not.toContain(process.execPath);
    expect(await read(file)).not.toContain(folder);
  }
});

test("agent.TOOLS.1: the command refuses a tool it does not know", async () => {
  await expect(
    run(process.execPath, [bin, "init", repo, "--for", "codex,emacs"]),
  ).rejects.toThrow("claude,codex,opencode,other");
  expect(present()).toEqual([]);
});

test("agent.TOOLS.2: settings that are already there stay, with their comments", async () => {
  await serve();
  const toml = '# My model\r\nmodel = "x" # fast\r\n\r\n[mcp_servers.mine]\r\n';
  await write(".codex/config.toml", toml);
  await write(".codex/hooks.json", '{"hooks":{"Stop":[]},"mine":1}');
  const open = '{\n  "model": "m",\n  "mcp": { "servers": { "mine": {} } }\n}';
  await write("opencode.json", open);
  await init(repo, { for: ["codex", "opencode"] });
  const after = await read(".codex/config.toml");
  expect(after).toBe(
    `${toml}\r\n[mcp_servers.planner]\r\ncommand = "planner"\r\nargs = ["mcp"]\r\n`,
  );
  expect(JSON.parse(await read(".codex/hooks.json"))).toEqual({
    hooks: {
      Stop: [],
      PreToolUse: [{ matcher: "apply_patch", hooks: [codexHook] }],
    },
    mine: 1,
  });
  expect(JSON.parse(await read("opencode.json"))).toMatchObject({
    model: "m",
    mcp: { servers: { mine: {}, planner: { type: "local" } } },
  });

  // A connection that a person changed is kept, in every form.
  for (const mine of [
    '[mcp_servers.planner]\ncommand = "other"\n',
    '[mcp_servers]\nplanner = { command = "other" }\n',
  ]) {
    await write(".codex/config.toml", mine);
    const said = (await init(repo, { for: ["codex"] })).join("\n");
    expect(await read(".codex/config.toml")).toBe(mine);
    expect(said).toContain("was changed by someone");
  }
});

test("agent.TOOLS.2: a file that cannot be changed safely stops everything, and says what to add", async () => {
  await serve();
  const only = async (file: string, text: string) => {
    for (const one of present()) await rm(join(repo, one));
    await write(file, text);
    const failed = init(repo, { for: ["codex", "opencode"] });
    await expect(failed).rejects.toThrow("Nothing was changed");
    expect(present()).toEqual([file].filter((one) => allFiles.includes(one)));
    expect(await read(file)).toBe(text);
    return failed.catch((error: Error) => error.message);
  };
  const add = '[mcp_servers.planner]\ncommand = "planner"\nargs = ["mcp"]';
  for (const toml of [
    'mcp_servers = { mine = { command = "x" } }\n',
    'text = """\nnever closed\n',
  ]) {
    expect(await only(".codex/config.toml", toml)).toContain(add);
  }
  expect(await only(".codex/hooks.json", '{"hooks": []}')).toContain(
    "planner hook codex",
  );
  const text = '{\n  // My model, see https://x\n  "model": "a//b",\n}\n';
  const said = await only("opencode.json", text);
  expect(said).toContain("it has comments");
  expect(said).toContain('"command": [\n          "planner"');

  // Once a person has added it, the same file is fine.
  const added =
    '{ // Mine\n "mcp": { "servers": { "planner": { "type": "local", "command": ["planner", "mcp"], }, }, }, }';
  await write("opencode.json", added);
  await init(repo, { for: ["opencode"] });
  expect(await read("opencode.json")).toBe(added);
});

test("agent.SKILL.4: both skill folders get the same text", async () => {
  await serve();
  const [inClaude, inAgents] = [allFiles[2] ?? "", allFiles[7] ?? ""];
  await init(repo, { for: ["claude", "codex", "opencode"] });
  expect(await read(inAgents)).toBe(await read(inClaude));
  // Also when the repository has its own text.
  await rm(join(repo, inAgents));
  await write(inClaude, "My own skill.");
  const said = await init(repo, { for: ["codex"] });
  expect(await read(inAgents)).toBe("My own skill.");
  expect(said.join("\n")).toContain("differs from the one that comes with");
});

test("agent.CODEX.3: init says how to trust the project and the hook", async () => {
  await serve();
  const said = (await init(repo, { for: ["codex"] })).join("\n");
  expect(said).toContain("does nothing until you trust it");
  expect(said).toMatch(/trust the project[\s\S]*\/hooks[\s\S]*trust it/);
  expect((await init(repo)).join("\n")).not.toContain("/hooks");
});

test("agent.OTHER.1: only the marked section of AGENTS.md changes", async () => {
  await serve();
  await write("AGENTS.md", "# Rules\n\nUse tabs.\n");
  const said = (await init(repo, { for: ["other"] })).join("\n");
  expect(said).toContain('"command": "planner"');
  const first = await read("AGENTS.md");
  expect(first).toMatch(/^# Rules\n\nUse tabs\.\n\n<!-- planner:start -->/);
  expect(first).toContain(".agents/skills/visual-plan/SKILL.md");
  expect(present()).toEqual(allFiles.slice(7));

  await write(
    "AGENTS.md",
    `${first.replace("Code in this repository", "Old words")}\nMore rules.\n`,
  );
  await init(repo, { for: ["other"] });
  expect(await read("AGENTS.md")).toBe(`${first}\nMore rules.\n`);

  const half = "# Rules\n<!-- planner:start -->\nNo end.\n";
  await write("AGENTS.md", half);
  await expect(init(repo, { for: ["other"] })).rejects.toThrow("in pairs");
  expect(await read("AGENTS.md")).toBe(half);
});

const commit = (...args: string[]) =>
  run("git", [
    ...["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t"],
    ...["commit", "-q", "--allow-empty", "-m", "x", ...args],
  ]);

test("agent.COMMIT.1: a commit without an approved plan is refused, and a person can go on anyway", async () => {
  await serve();
  await init(repo, { commitCheck: true });
  await expect(commit()).rejects.toThrow("or was not found");
  await addCommand();
  const refused = await commit().catch((error) => error.stderr);
  expect(refused).toContain(WHY);
  expect(refused).toContain("git commit --no-verify");
  approved = [SHOP];
  await commit();
  approved = [];
  await commit("--no-verify");
  await stop();
  await expect(commit()).rejects.toThrow("planner is not running");
});

test("agent.COMMIT.2: the commit check is added only when asked for, and never replaces a hook", async () => {
  await serve();
  const hook = ".git/hooks/pre-commit";
  await init(repo);
  expect(existsSync(join(repo, hook))).toBe(false);
  await init(repo, { commitCheck: true });
  const ours = await read(hook);
  expect((await init(repo, { commitCheck: true })).join("\n")).toMatch(
    /Kept .*pre-commit/,
  );
  expect(await read(hook)).toBe(ours);

  const mine = "#!/bin/sh\nnpm test\n# planner hook commit\n";
  await write(hook, mine);
  const said = (await init(repo, { commitCheck: true })).join("\n");
  expect(await read(hook)).toBe(mine);
  expect(said).toContain("already a pre-commit hook");
  expect(said).toContain(ours.trim().split("\n").at(-1));

  // A folder of hooks that every repository uses is left alone.
  const shared = join(folder, "hooks");
  await run("git", ["-C", repo, "config", "core.hooksPath", shared]);
  const other = (await init(repo, { commitCheck: true })).join("\n");
  expect(other).toContain("used by other repositories too");
  expect(existsSync(shared)).toBe(false);
});

test("agent.DOCTOR.1: doctor names each missing part and how to fix it", async () => {
  const look = async () => {
    const { healthy, said } = await doctor(repo);
    return { healthy, text: said.join("\n") };
  };
  const empty = await look();
  expect(empty.healthy).toBe(false);
  expect(empty.text).toContain(
    'Server: It is not running. Run "planner start"',
  );
  expect(empty.text).toContain("Command: It was not found");
  for (const tool of ["claude", "codex", "opencode", "other"]) {
    expect(empty.text).toContain(`run "planner init --for ${tool}"`);
  }

  await serve();
  await addCommand();
  await init(repo, {
    for: ["claude", "codex", "opencode", "other"],
    commitCheck: true,
  });
  const full = await look();
  expect(full.text).not.toContain("Fix ");
  expect(full.healthy).toBe(true);

  const names = [
    ["claude", "Connection"],
    ["claude", "Hook"],
    ["claude", "Skill"],
    ["codex", "Connection"],
    ["codex", "Hook"],
    ["opencode", "Connection"],
    ["opencode", "Hook"],
    ["codex", "Skill"],
  ] as const;
  for (const [at, [tool, part]] of names.entries()) {
    const file = allFiles[at] ?? "";
    const text = await read(file);
    await rm(join(repo, file));
    const { healthy, text: said } = await look();
    expect(healthy, file).toBe(false);
    expect(said).toContain(
      `Fix  ${part}: ${file} is missing. Run "planner init --for ${tool}".`,
    );
    expect(existsSync(join(repo, file)), "doctor changes nothing").toBe(false);
    await write(file, text);
  }
});

test("agent.DOCTOR.2: doctor says what it cannot see, and never prints the secret", async () => {
  await serve();
  await init(repo, { for: ["codex", "opencode"] });
  const said = (await doctor(repo)).said.join("\n");
  const unseen = said.slice(said.indexOf("What this cannot see"));
  expect(unseen).toContain("whether you trust the project and the hook");
  expect(unseen).toContain("whether OpenCode loaded the plugin");
  expect(unseen).toContain("written by shell commands");
  expect(unseen).not.toContain("Claude Code");
  expect(said).toContain("running at http://127.0.0.1");
  expect(said).not.toContain(SECRET);
});
