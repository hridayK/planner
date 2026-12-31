import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { PRODUCT_NAME } from "@planner/schema/product";
import { dataFolder, findRunning } from "@planner/server";
import { planCommitCheck } from "./commit.ts";
import { ask } from "./local.ts";
import { git, PROJECT_FILE, projectIn, readSetting } from "./repository.ts";
import { type ToolId, tools } from "./tools.ts";

type Project = { id: string; name: string };

export type InitOptions = {
  project?: string;
  /** The coding tools to set up. */
  for?: ToolId[];
  commitCheck?: boolean;
};

/** Finds the project of a repository, or makes one. */
async function findProject(
  known: string | null,
  folder: string,
  wanted?: string,
) {
  if (known && !(await findRunning(dataFolder()))) return known;
  const projects = await ask<Project[]>("GET", "/projects");
  const create = async (name: string, id?: string) =>
    (await ask<Project>("POST", "/projects", { name, ...(id && { id }) })).id;
  const name = basename(folder);
  if (known) {
    const there = projects.some(({ id }) => id === known);
    return there ? known : create(name, known);
  }
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const found = projects.filter(
    (project) =>
      same(project.name, wanted ?? name) || (wanted && project.id === wanted),
  );
  if (!wanted) {
    if (found.length === 0) return create(name);
    throw new Error(
      `There is already a project called "${name}". To use it, add --project "${name}". To make a new one, rename that project first.`,
    );
  }
  if (found.length === 1 && found[0]) return found[0].id;
  throw new Error(
    found.length === 0
      ? `There is no project called "${wanted}".`
      : `Several projects are called "${wanted}". Use an ID: ${found.map(({ id }) => id).join(", ")}`,
  );
}

// agent.INIT.1, agent.TOOLS.1
/**
 * Connects a repository to the planner and to the chosen coding tools. Reads
 * every file before it writes any, so a file it cannot change safely leaves
 * nothing half done.
 */
export async function init(
  place: string,
  options: InitOptions = {},
): Promise<string[]> {
  const top = await git(resolve(place), "rev-parse", "--show-toplevel");
  if (!top) throw new Error(`${resolve(place)} is not in a Git repository.`);
  const root = resolve(top);
  const chosen = [...new Set(options.for ?? ["claude" as const])];

  const project = await readSetting(root, PROJECT_FILE);
  const known = project === null ? null : projectIn(project);
  // By name, because two tools can need the same file.
  const next = new Map<string, { before: string | null; after: string }>();
  const notes = new Set<string>();
  for (const id of chosen) {
    for (const { file, before, edit, note } of await tools[id].files(root)) {
      next.set(file, { before, after: edit() });
      const text = note?.();
      if (text) notes.add(text);
    }
  }
  const commit = options.commitCheck ? await planCommitCheck(root) : null;

  const running = await findRunning(dataFolder());
  const id = await findProject(known, root, options.project);
  // Approved plans are saved there from now on.
  if (running) await ask("PUT", `/projects/${id}/folder`, { folder: root });

  const said: string[] = [];
  const write = async (file: string, before: string | null, after: string) => {
    if (after === before) {
      said.push(`Kept     ${file}`);
      return;
    }
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), after, {
      flag: before === null ? "wx" : "w",
    });
    said.push(`${before === null ? "Added  " : "Changed"}  ${file}`);
  };
  await write(
    PROJECT_FILE,
    project,
    project ?? `${JSON.stringify({ project: id }, null, 2)}\n`,
  );
  for (const [file, { before, after }] of next) {
    await write(file, before, after);
  }
  if (commit) {
    if (commit.file) {
      await mkdir(dirname(commit.file), { recursive: true });
      await writeFile(commit.file, commit.text, { mode: 0o755, flag: "wx" });
    }
    said.push(commit.say);
  }

  for (const note of notes) said.push("", note);
  const settings = ".claude/settings.local.json";
  if (
    next.has(settings) &&
    (await git(root, "check-ignore", settings)) === null
  ) {
    said.push(
      "",
      `Add ${settings} to .gitignore. It holds paths that are only right on this computer.`,
    );
  }
  for (const id of chosen) {
    const { after } = tools[id];
    if (after) said.push("", after);
  }
  if (!running) {
    said.push(
      "",
      `Run this again while ${PRODUCT_NAME} is running, so approved plans can be saved here.`,
    );
  }
  return said;
}
