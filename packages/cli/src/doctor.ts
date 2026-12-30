import { exec } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";
import { PRODUCT_NAME } from "@planner/schema/product";
import { dataFolder, findRunning, type Running } from "@planner/server";
import { findCommitCheck } from "./commit.ts";
import { git, PROJECT_FILE, projectIn, readSetting } from "./repository.ts";
import { readSettings } from "./settings.ts";
import { type ToolFile, type ToolId, tools } from "./tools.ts";

const NAMES = {
  connection: "Connection",
  skill: "Skill",
  hook: "Hook",
  instructions: "Instructions",
};

/** Whether the planner command starts by name, and knows these hooks. */
async function findCommand(): Promise<string | null> {
  const fix = `Put a ${PRODUCT_NAME} command in a folder in your PATH, as the README shows, then open a new terminal.`;
  try {
    const { stdout } = await promisify(exec)(`${PRODUCT_NAME} hook --help`, {
      cwd: homedir(),
      timeout: 20_000,
      windowsHide: true,
    });
    return stdout.includes("opencode")
      ? null
      : `It is an older version. Update the copy of ${PRODUCT_NAME} that it starts.`;
  } catch {
    return `It was not found or does not start. ${fix}`;
  }
}

function hasSkillHeader(text: string) {
  const plain = text.replaceAll("\r\n", "\n");
  const end = plain.indexOf("\n---\n");
  const metadata = plain.slice(0, end);
  return (
    plain.startsWith("---\n") &&
    end > 0 &&
    plain.slice(end + 5).trim().length > 0 &&
    /^name:[ \t]*visual-plan[ \t]*$/m.test(metadata) &&
    /^description:[ \t]*\S/m.test(metadata)
  );
}

/** What is wrong with one file, or null when it is in place. */
function problemWith(one: ToolFile, id: ToolId): string | null {
  const fix = `Run "${PRODUCT_NAME} init --for ${id}".`;
  if (one.before === null) return `${one.file} is missing. ${fix}`;
  if (one.part === "skill" && !hasSkillHeader(one.before))
    return `${one.file} needs a visual-plan skill header and instructions. Check your changes before reinstalling it.`;
  if (
    one.part === "hook" &&
    one.file.endsWith(".json") &&
    readSettings(one.before)?.disableAllHooks === true
  )
    return `Hooks are disabled in ${one.file}. Review disableAllHooks.`;
  try {
    return one.edit() === one.before
      ? null
      : `${one.file} has no part for ${PRODUCT_NAME}, or one from another copy or version of it. ${fix}`;
  } catch {
    return `Check ${one.file}. ${fix}`;
  }
}

/** Whether a file has anything of ours, even when it needs a fix. */
function hasOurs({ part, before, edit }: ToolFile): boolean {
  // Several tools share one skill folder, so it says nothing about one tool.
  if (part === "skill" || before === null) return false;
  if (part === "instructions") return before.includes(`<!-- ${PRODUCT_NAME}:`);
  if (before.includes(PRODUCT_NAME)) return true;
  try {
    return edit() === before;
  } catch {
    return false;
  }
}

async function checkProject(
  root: string,
  running: Running | null,
  fix: string,
): Promise<[string | null, string?]> {
  let id: string;
  try {
    const text = await readSetting(root, PROJECT_FILE);
    if (text === null) return [`${PROJECT_FILE} is missing. ${fix}`];
    id = projectIn(text);
  } catch {
    return [`${PROJECT_FILE}. Check its permissions, JSON and project ID.`];
  }
  if (!running)
    return [
      null,
      `${PROJECT_FILE} found. Server registration was not checked.`,
    ];
  const get = (path: string) =>
    fetch(`${running.url}/api/local/projects${path}`, {
      headers: { "x-planner-secret": running.secret },
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
  try {
    const response = await get(`/${id}/folder`);
    // Older servers also return 404 for an unknown route. Confirm the
    // project is absent before suggesting that the user reconnect it.
    if (response.status === 404) {
      const list = await get("");
      const projects = list.ok ? await list.json() : null;
      if (Array.isArray(projects)) {
        if (!projects.some((project) => project?.id === id))
          return [`Project not found on this server. ${fix}`];
        return [
          "Project found. Restart the server with this version to check its folder.",
        ];
      }
    }
    if (response.ok) {
      const { folder } = (await response.json()) as { folder: unknown };
      if (folder === null) return [`Project has no connected folder. ${fix}`];
      if (typeof folder === "string" && isAbsolute(folder)) {
        return resolve(folder) === root
          ? [null, `${PROJECT_FILE} matches this folder on the server.`]
          : [`Project is connected to a different folder. ${fix}`];
      }
    }
  } catch {
    // A server can stop after the health check.
  }
  return [
    "Could not verify the project. Restart the server with this version and retry.",
  ];
}

// agent.DOCTOR.1, agent.DOCTOR.2
/**
 * Says what is in place for each coding tool and how to fix the rest. It only
 * reads. It never prints the secret of the running planner.
 */
export async function doctor(
  place: string,
  selected?: ToolId[],
): Promise<{ healthy: boolean; said: string[] }> {
  const top = await git(resolve(place), "rev-parse", "--show-toplevel");
  if (!top) throw new Error(`${resolve(place)} is not in a Git repository.`);
  const root = resolve(top);
  const said: string[] = [];
  let healthy = true;
  const report = (name: string, problem: string | null, fine = "in place") => {
    if (problem) healthy = false;
    const text = (problem ?? fine).replaceAll("\n", "\n    ");
    said.push(`  ${problem ? "Fix" : "OK "}  ${name}: ${text}`);
  };

  said.push("For every tool");
  const [running, command, branch] = await Promise.all([
    findRunning(dataFolder()),
    findCommand(),
    git(root, "symbolic-ref", "--short", "-q", "HEAD"),
  ]);
  report(
    "Server",
    running ? null : `It is not running. Run "${PRODUCT_NAME} start".`,
    `running at ${running?.canvas}`,
  );
  report("Command", command);
  report(
    "Branch",
    branch ? null : "Check out a Git branch before planning edits.",
    "checked out",
  );
  const candidates = selected ?? (Object.keys(tools) as ToolId[]);
  const setups = await Promise.all(
    candidates.map(async (id) => {
      const files = await tools[id].files(root).catch(() => null);
      return { id, files, required: !!selected || !!files?.some(hasOurs) };
    }),
  );
  // Name the selected or detected tools when suggesting how to reconnect.
  const required = setups
    .filter((setup) => setup.required)
    .map((setup) => setup.id);
  const setup = required.length ? ` --for ${required.join(",")}` : "";
  report(
    "Project",
    ...(await checkProject(
      root,
      running,
      `Run "${PRODUCT_NAME} init${setup}".`,
    )),
  );

  const unseen: string[] = [];
  for (const { id, files, required } of setups) {
    const tool = tools[id];
    said.push("", tool.name);
    if (!files) {
      report(
        "Settings",
        `Check for links and unreadable files before running "${PRODUCT_NAME} init --for ${id}".`,
      );
      continue;
    }
    if (!required) {
      said.push(
        `  Not set up. To use it, run "${PRODUCT_NAME} init --for ${id}".`,
      );
      continue;
    }
    for (const one of files) {
      const problem = problemWith(one, id);
      // A customized skill is fine. Changed commands need review.
      const note = problem ? null : (one.note?.() ?? null);
      const needsReview = one.part === "hook" || one.part === "connection";
      report(
        NAMES[one.part],
        problem ?? (needsReview ? note : null),
        note ? `there, but changed. ${note}` : "in place",
      );
    }
    if (id === "codex")
      said.push(
        `  Compare .codex/hooks.json with "${PRODUCT_NAME} hook codex --config".`,
      );
    if (id === "other") {
      said.push("  --   Hook: there is none for these tools.");
    }
    unseen.push(`  ${tool.name}: ${tool.unseen}.`);
  }

  const { installed } = await findCommitCheck(root);
  said.push(
    "",
    "Commit check",
    installed
      ? "  OK   in place"
      : `  Not set up. It is optional. To add it, run "${PRODUCT_NAME} init --commit-check".`,
    "",
    "What this cannot see",
    ...unseen,
    "  Whether a tool that is already open has read these files. Start a new session after a change.",
    ...(required.includes("codex")
      ? ["  Type /mcp in Codex to check the connection."]
      : []),
    "  Files written by shell commands, which no hook checks.",
  );
  return { healthy, said };
}
