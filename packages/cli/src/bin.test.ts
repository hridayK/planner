import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";

const bin = fileURLToPath(new URL("./bin.ts", import.meta.url));
let folder: string;
let server: ChildProcess;
let printed = "";
let env: NodeJS.ProcessEnv;

const startArgs = ["start", "--port", "0", "--canvas-at", "127.0.0.1:5173"];
const run = (...args: string[]) =>
  promisify(execFile)(process.execPath, [bin, ...args], { env });

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "planner-cli-"));
  env = { ...process.env, PLANNER_DATA_DIR: folder };
  server = spawn(process.execPath, [bin, ...startArgs], { env });
  await new Promise<void>((resolve, reject) => {
    server.stdout?.on("data", (data) => {
      printed += data;
      if (printed.includes("Ctrl+C")) resolve();
    });
    server.once("exit", () => reject(new Error(`It stopped: ${printed}`)));
  });
});
afterAll(async () => {
  const stopped = new Promise((resolve) => server.once("exit", resolve));
  server.kill();
  await stopped;
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

test("agent.LOCAL.1: start prints one address, and a second start prints the same", async () => {
  const addresses = (text: string) => text.match(/https?:\/\/\S+/g);
  expect(addresses(printed)).toEqual(["http://127.0.0.1:5173"]);
  const { stdout } = await run(...startArgs);
  expect(stdout).toContain("already running at");
  expect(addresses(stdout)?.map((at) => at.replace(/\.$/, ""))).toEqual(
    addresses(printed),
  );
});

test("agent.LOCAL.2, agent.CONNECT.6: there is no --lan option and no token command", async () => {
  await expect(run("start", "--lan")).rejects.toThrow("unknown option");
  await expect(run("token", "list")).rejects.toThrow("unknown command");
  expect((await run("--help")).stdout).not.toMatch(/token|sign in/i);
});

test("agent.INIT.1, agent.HOOK.1, agent.CODEX.1, agent.GUARD.1: a new repository starts without edits allowed", async () => {
  const repository = join(folder, "shop");
  await promisify(execFile)("git", ["init", "-q", repository]);
  const { stdout } = await run("init", repository);
  expect(stdout).toContain("Added    planner.json");
  const settings = JSON.parse(
    await readFile(join(repository, ".claude", "settings.local.json"), "utf8"),
  );
  const { command, args } = settings.hooks.PreToolUse[0].hooks[0];
  const hook = promisify(execFile)(command, args, { env });
  const path = join(repository, "a.ts");
  hook.child.stdin?.end(JSON.stringify({ tool_input: { file_path: path } }));
  const answer = JSON.parse((await hook).stdout).hookSpecificOutput;
  expect(answer.permissionDecision).toBe("deny");
  expect(answer.permissionDecisionReason).toContain("no approved plan");

  const codex = run("hook", "codex");
  codex.child.stdin?.end(
    JSON.stringify({
      cwd: repository,
      tool_name: "apply_patch",
      tool_input: {
        command: "*** Begin Patch\n*** Add File: a.ts\n+new\n*** End Patch",
      },
    }),
  );
  const decision = JSON.parse((await codex).stdout).hookSpecificOutput;
  expect(decision).toEqual(answer);
  expect(decision.permissionDecisionReason).toContain("start_plan");
});

test("agent.CODEX.3: init --for codex installs just the project files, then explains both trust decisions", async () => {
  const repository = join(folder, "codex-only");
  await promisify(execFile)("git", ["init", "-q", repository]);
  const { stdout } = await run("init", "--for", "codex", repository);
  expect(stdout).toMatch(
    /does nothing until[\s\S]+trust the project[\s\S]+\/hooks/,
  );
  expect(stdout).not.toContain(".claude");
  for (const file of [
    ".mcp.json",
    ".claude/settings.local.json",
    ".claude/skills/visual-plan/SKILL.md",
  ]) {
    await expect(readFile(join(repository, file))).rejects.toMatchObject({
      code: "ENOENT",
    });
  }
  const config = await readFile(join(repository, ".codex/config.toml"), "utf8");
  expect(config).toBe(
    '[mcp_servers.planner]\ncommand = "planner"\nargs = ["mcp"]\n',
  );
  const hook = await readFile(join(repository, ".codex/hooks.json"), "utf8");
  expect(hook).toBe((await run("hook", "codex", "--config")).stdout);
  expect(hook).not.toContain(folder);
  const again = await run("init", repository, "--for", "codex");
  expect(again.stdout.match(/^Kept/gm)).toHaveLength(4);
  expect(again.stdout).not.toMatch(/Added|Changed/);
});

test("agent.DOCTOR.1, agent.DOCTOR.2: doctor checks the live server and reports Codex trust as a manual step", async () => {
  const repository = join(folder, "doctor");
  const git = promisify(execFile);
  await git("git", ["init", "-q", "-b", "feature", repository]);
  await run("init", "--for", "codex", repository);
  const { secret } = JSON.parse(
    await readFile(join(folder, "running.json"), "utf8"),
  );
  const name = process.platform === "win32" ? "planner.cmd" : "planner";
  const command = `"${process.execPath}" "${bin}"`;
  await writeFile(
    join(folder, name),
    process.platform === "win32"
      ? `@echo off\r\n${command} %*\r\n`
      : `#!/bin/sh\nexec ${command} "$@"\n`,
    { mode: 0o755 },
  );
  const check = (...args: string[]) =>
    promisify(execFile)(process.execPath, [bin, "doctor", ...args], {
      cwd: join(repository, ".codex"),
      env: { ...env, PATH: folder + delimiter + env.PATH },
    });
  const { stdout, stderr } = await check();
  expect(stdout).toContain("matches this folder");
  expect(stdout).toContain("It is optional");
  expect(stdout).toContain("whether you trust the project and the hook");
  expect(stdout).toContain("/hooks");
  expect(stdout + stderr).not.toContain(secret);
  await expect(check("--for", "claude")).rejects.toMatchObject({
    code: 1,
    stdout: expect.stringContaining("planner init --for claude"),
  });
  await run("init", "--for", "claude,codex", repository);
  expect((await check()).stdout.match(/OK +Hook/g)).toHaveLength(2);
  const other = join(folder, "other");
  await git("git", ["init", "-q", other]);
  await writeFile(
    join(other, "planner.json"),
    await readFile(join(repository, "planner.json")),
  );
  await run("init", "--for", "codex", other);
  await expect(check("--for", "codex")).rejects.toMatchObject({
    code: 1,
    stdout: expect.stringContaining("different folder"),
  });
});

test("agent.CODEX.2: --config prints the hook used by init", async () => {
  const { stdout } = await run("hook", "codex", "--config");
  const { codexGroup } = await import("./codex.ts");
  expect(JSON.parse(stdout)).toEqual({ hooks: { PreToolUse: [codexGroup] } });
});

test("agent.CONNECT.1, agent.CODEX.4, agent.OPENCODE.3: a tool connects without a token, and never sees the secret or an old token", async () => {
  const token = "planner_left-from-before";
  const repository = join(folder, "with-connection");
  await mkdir(repository);
  await writeFile(join(repository, ".env"), `PLANNER_TOKEN=${token}\n`);
  const running = await readFile(join(folder, "running.json"), "utf8");
  const { secret } = JSON.parse(running);
  const connection = spawn(process.execPath, [bin, "mcp"], {
    cwd: repository,
    env: { ...env, PLANNER_TOKEN: token },
  });
  let output = "";
  connection.stderr.on("data", (data) => {
    output += data;
  });
  const waiting = new Map<number, (answer: unknown) => void>();
  createInterface(connection.stdout).on("line", (line) => {
    output += line;
    const { id, result } = JSON.parse(line);
    waiting.get(id)?.(result);
  });
  const send = (message: object) =>
    connection.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`,
    );
  const request = (id: number, method: string, params: object) =>
    new Promise<unknown>((resolve) => {
      waiting.set(id, resolve);
      send({ id, method, params });
    });
  await request(1, "initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  send({ method: "notifications/initialized" });
  const answer = await request(2, "tools/call", {
    name: "search_plans",
    arguments: { query: "" },
  });
  expect(answer).toMatchObject({
    content: [{ text: expect.stringContaining('"plans"') }],
  });
  expect(output).not.toContain(token);
  expect(secret).toMatch(/\S{20}/);
  expect(output).not.toContain(secret);
  // It ends by itself when the coding tool goes away.
  const ended = new Promise((resolve) => connection.once("exit", resolve));
  connection.stdin.end();
  expect(await ended).toBe(0);
});

test("backup.DATA.1: a running server is backed up, and the key only when asked", async () => {
  const read = (...path: string[]) => readFile(join(folder, ...path), "utf8");
  const plain = join(folder, "plain.json");
  expect((await run("backup", plain)).stdout).toContain("key is not in it");
  expect(await read("plain.json")).not.toContain("PRIVATE KEY");
  await expect(run("backup", plain)).rejects.toThrow("already exists");
  await expect(run("restore", plain)).rejects.toThrow("already has data");

  const whole = join(folder, "whole.json");
  await run("backup", whole, "--include-key");
  await promisify(execFile)(process.execPath, [bin, "restore", whole], {
    env: { ...env, PLANNER_DATA_DIR: join(folder, "restored") },
  });
  expect(await read("restored", "signing-key.pem")).toBe(
    await read("signing-key.pem"),
  );
});
