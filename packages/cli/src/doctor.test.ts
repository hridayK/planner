import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { doctor } from "./doctor.ts";
import { init } from "./init.ts";
import type { ToolId } from "./tools.ts";

const toolFiles = {
  codex: {
    connection: ".codex/config.toml",
    hook: ".codex/hooks.json",
    skill: ".agents/skills/visual-plan/SKILL.md",
  },
  claude: { hook: ".claude/settings.local.json" },
};

const project = "11111111-2222-4333-8444-555555555555";
const secret = "private-test-value";
let folder: string;
let repo: string;
const path = (file: string) => join(repo, file);
const write = (file: string, value: string) => writeFile(path(file), value);
const read = (file: string) => readFile(path(file), "utf8");
const check = async (tool?: ToolId) =>
  (await doctor(repo, tool ? [tool] : undefined)).said.join("\n");

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "planner-doctor-"));
  repo = join(folder, "shop");
  vi.stubEnv("PLANNER_DATA_DIR", join(folder, "data"));
  await promisify(execFile)("git", ["init", "-q", "-b", "main", repo]);
  await write("planner.json", JSON.stringify({ project }));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

test("agent.DOCTOR.1: an offline server does not prevent checking each file", async () => {
  await init(repo, { for: ["claude", "codex"] });
  await write(
    toolFiles.codex.connection,
    '[mcp_servers.planner]\ncommand = "other"\nargs = ["mcp"]',
  );
  await rename(path(toolFiles.codex.skill), path("custom.md"));
  await write(
    toolFiles.claude.hook,
    (await read(toolFiles.claude.hook)).replace("bin.ts", "moved.ts"),
  );
  const report = await check();
  expect(report).toContain("planner start");
  expect(report).toMatch(
    /Claude Code[\s\S]+Fix +Hook[\s\S]+planner init --for claude/,
  );
  expect(report).toMatch(/Codex[\s\S]+Fix +Connection[\s\S]+Fix +Skill/);
  expect(report).toContain("planner init --for codex");
  expect(report).toMatch(/OK +Hook: in place/);
  expect(await check("codex")).not.toContain("Claude Code");
  await expect(read(toolFiles.codex.skill)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("agent.DOCTOR.1: a missing project and linked settings are reported without following or fixing them", async () => {
  await rename(path("planner.json"), path("saved.json"));
  await symlink(folder, path(".codex"), "junction");
  const report = await check("codex");
  expect(report).toMatch(/Fix +Project: planner\.json/);
  expect(report).toMatch(/Fix +Settings: Check for links/);
  expect(report).toContain("planner init --for codex");
  await expect(read("planner.json")).rejects.toMatchObject({ code: "ENOENT" });
  await expect(doctor(folder)).rejects.toThrow("not in a Git repository");
});

test("agent.DOCTOR.2: edited settings are never printed, executed or rewritten", async () => {
  await init(repo, { for: ["codex"] });
  const { connection, hook, skill } = toolFiles.codex;
  await write(connection, `[mcp_servers.planner]\ncommand = "${secret}"`);
  await write(hook, `{"hooks": {"PreToolUse": [${secret}]}}`);
  await write(skill, (await read(skill)) + secret);
  const snapshot = () =>
    Promise.all(
      [connection, hook, skill].map(async (file) => [
        await read(file),
        (await stat(path(file))).mtimeMs,
      ]),
    );
  const before = await snapshot();
  const report = await check("codex");
  expect(report).not.toContain(secret);
  expect(report).toMatch(/Fix +Connection/);
  expect(report).toMatch(/OK +Skill: there, but changed/);
  expect(report).toContain("planner hook codex --config");
  expect(await snapshot()).toEqual(before);
  await write(skill, "---\nname: visual-plan\n");
  expect(await check("codex")).toMatch(/Fix +Skill/);
});

test.each([403, 404])(
  "agent.DOCTOR.2: server error %i cannot disclose the secret or trigger a write",
  async (status) => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      if (request.url === "/api/health") response.end('{"name":"planner"}');
      else if (request.url === "/api/local/projects")
        response.end(JSON.stringify([{ id: project, name: secret }]));
      else {
        response.writeHead(status);
        response.end(
          JSON.stringify({ message: request.headers["x-planner-secret"] }),
        );
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("No address");
      const url = `http://127.0.0.1:${address.port}`;
      await mkdir(join(folder, "data"));
      await writeFile(
        join(folder, "data/running.json"),
        JSON.stringify({ url, canvas: url, secret }),
      );
      const report = await check("codex");
      expect(report).not.toContain(secret);
      if (status === 404) {
        expect(report).toContain("Project found. Restart the server");
        expect(report).not.toContain("Project not found");
      } else expect(report).toContain("Could not verify the project");
      expect(requests).toEqual([
        "GET /api/health",
        `GET /api/local/projects/${project}/folder`,
        ...(status === 404 ? ["GET /api/local/projects"] : []),
      ]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  },
);
