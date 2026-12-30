import { lstat, realpath } from "node:fs/promises";
import { dirname } from "node:path";
import type { EditAnswer } from "@planner/schema";
import { PRODUCT_NAME } from "@planner/schema/product";
import { dataFolder, findRunning } from "@planner/server";
import { findPlace, findRepository, PROJECT_FILE } from "./repository.ts";

export type Verdict =
  | { answer: "allowed" }
  /** "unknown" means that the planner could not be asked. */
  | { answer: "refused" | "unknown"; reason: string };

const unknown = (reason: string): Verdict => ({ answer: "unknown", reason });

function isAnswer(value: unknown): value is EditAnswer {
  return (
    typeof value === "object" &&
    value !== null &&
    "allowed" in value &&
    typeof value.allowed === "boolean" &&
    "reason" in value &&
    typeof value.reason === "string"
  );
}

/** A link and its target can be in different projects. For a new file,
 * resolve its nearest existing parent. A dangling link must fail the check. */
async function affectedPaths(paths: string[]) {
  const affected = new Set<string>();
  for (const path of new Set(paths)) {
    affected.add(path);
    let existing = path;
    for (;;) {
      try {
        await lstat(existing);
        break;
      } catch (error) {
        const parent = dirname(existing);
        if (
          parent === existing ||
          (error as NodeJS.ErrnoException).code !== "ENOENT"
        )
          throw error;
        existing = parent;
      }
    }
    const target = await realpath(existing);
    if (target !== existing) affected.add(target);
  }
  return affected;
}

/** Asks about one repository. Its branch decides for every file in it. */
async function askAbout(root: string, projectId: string): Promise<Verdict> {
  const { branch, commit } = await findPlace(root);
  if (!branch) return unknown("No Git branch is checked out.");
  const running = await findRunning(dataFolder());
  if (!running) {
    return unknown(
      `${PRODUCT_NAME} is not running. Start it with "${PRODUCT_NAME} start".`,
    );
  }
  const query = new URLSearchParams({ projectId, branch, commit });
  const response = await fetch(`${running.url}/api/local/may-edit?${query}`, {
    headers: { "x-planner-secret": running.secret },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  const answer: unknown = response.ok ? await response.json() : null;
  if (!isAnswer(answer)) return unknown(`${PRODUCT_NAME} could not answer.`);
  const { allowed, reason } = answer;
  return allowed ? { answer: "allowed" } : { answer: "refused", reason };
}

// agent.GUARD.1, agent.GUARD.2
/**
 * Decides whether all of these files may be edited together, for any tool. One
 * file that may not be edited is enough to refuse. A file outside every
 * repository that uses the planner raises no objection.
 */
export async function checkEdit(paths: string[]): Promise<Verdict> {
  try {
    const projects = new Map<string, string>();
    for (const path of await affectedPaths(paths)) {
      const repository = await findRepository(path);
      if (repository)
        projects.set(await realpath(repository.root), repository.projectId);
    }
    const verdicts = await Promise.all(
      [...projects].map(([root, projectId]) => askAbout(root, projectId)),
    );
    return (
      verdicts.find(({ answer }) => answer === "refused") ??
      verdicts.find(({ answer }) => answer === "unknown") ?? {
        answer: "allowed",
      }
    );
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return unknown(why.startsWith(PROJECT_FILE) ? why : `It failed: ${why}.`);
  }
}

/**
 * Why an edit is refused, for tools that cannot ask the person. Null means
 * that there is no objection.
 */
export function refusal(verdict: Verdict): string | null {
  if (verdict.answer === "allowed") return null;
  if (verdict.answer === "refused") return verdict.reason;
  return `${verdict.reason} It is not known whether there is an approved plan, so this was refused. Stop and tell the person.`;
}
