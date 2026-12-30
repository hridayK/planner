import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { RanTests, SavedResults } from "@planner/schema";
import { readReport } from "@planner/server/junit";
import { ask } from "./local.ts";
import { findRepository, PROJECT_FILE } from "./repository.ts";

/** One report, with only the tests that name a step. */
async function readFrom(file: string): Promise<RanTests["reports"][number]> {
  // The time first, so a report that is written again in between seems older.
  const at = await stat(file).catch(() => null);
  if (!at?.isFile()) throw new Error(`There is no test report at ${file}.`);
  const text = await readFile(file, "utf8");
  try {
    const tests = readReport(text).filter(({ ids }) => ids.length > 0);
    return { writtenAt: at.mtime.toISOString(), tests };
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`);
  }
}

const steps = (count: number) => (count === 1 ? "1 step" : `${count} steps`);

// proof.SAVE.1, proof.SAVE.2
/** Saves the results in the running planner, or none when a file is wrong. */
export async function saveTests(files: string[], folder = process.cwd()) {
  const repository = await findRepository(folder);
  if (!repository) {
    throw new Error(
      `There is no ${PROJECT_FILE} here. Run "planner init" in the repository first.`,
    );
  }
  const reports = await Promise.all(
    files.map((file) => readFrom(resolve(folder, file))),
  );
  const { root, projectId } = repository;
  const { saved, changed } = await ask<SavedResults>(
    "PUT",
    `/projects/${projectId}/tests`,
    { folder: root, reports } satisfies RanTests,
  );
  const said: string[] = [];
  if (saved.length > 0) {
    said.push(`Saved the test results of ${steps(saved.length)}.`);
  } else if (changed.length === 0) {
    said.push(
      "Nothing was saved, because no test in these reports names a step of an approved plan.",
    );
  }
  if (changed.length > 0) {
    said.push(
      `Not saved for ${steps(changed.length)}, because the code changed after the tests ran: ${changed.join(", ")}. Run the tests again, then this command.`,
    );
  }
  return { said, complete: changed.length === 0 };
}
