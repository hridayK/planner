import { realpath, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  activeSteps,
  PRODUCT_NAME,
  type RanTests,
  type SavedResults,
  type StepTest,
} from "@planner/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { type Actor, change } from "./audit.ts";
import type { Database } from "./database.ts";
import { approvedRevision } from "./plans.ts";
import { conflict } from "./problem.ts";
import { getProject } from "./projects.ts";
import { openFolder } from "./repository.ts";
import { plans, testResults } from "./tables.ts";
import { type Reference, scanReferences } from "./trace/scan.ts";
import { fingerprintsOf, isCode } from "./trace/states.ts";

/** Every result of a step, and when the oldest of its reports was written. */
function byStep(reports: RanTests["reports"]) {
  const found = new Map<string, { tests: StepTest[]; ranAt: number }>();
  for (const { writtenAt, tests } of reports) {
    const at = Date.parse(writtenAt);
    for (const { name, outcome, ids } of tests) {
      for (const id of new Set(ids)) {
        const step = found.get(id) ?? { tests: [], ranAt: at };
        step.tests.push({ name, outcome });
        step.ranAt = Math.min(step.ranAt, at);
        found.set(id, step);
      }
    }
  }
  return found;
}

/** The steps of approved plans among some IDs. Others are no steps, or old. */
async function knownSteps(db: Database, projectId: string, ids: string[]) {
  const features = [...new Set(ids.map((id) => id.split(".", 1)[0] ?? ""))];
  if (features.length === 0) return [];
  const rows = await db
    .select({ id: plans.id })
    .from(plans)
    .where(
      and(
        eq(plans.projectId, projectId),
        inArray(plans.feature, features),
        isNull(plans.archivedAt),
        isNull(plans.deletedAt),
      ),
    );
  const approved = await Promise.all(
    rows.map(({ id }) => approvedRevision(db, id)),
  );
  const steps = approved.flatMap((one) => (one ? activeSteps(one.plan) : []));
  return steps.map(({ id }) => id).filter((id) => ids.includes(id));
}

/** Whether the code of a step was written after its tests ran. */
async function isNewer(folder: string, code: Reference[], ranAt: number) {
  const times = await Promise.all(
    code.map(({ path }) =>
      stat(join(folder, path)).then(
        ({ mtimeMs }) => Math.trunc(mtimeMs),
        () => Number.POSITIVE_INFINITY, // Gone since it was read.
      ),
    ),
  );
  return times.some((time) => time > ranAt);
}

// proof.SAVE.3, proof.SAVE.4
/** Saves the results of tests that name a step, with the code as it is now. */
export async function saveResults(
  db: Database,
  actor: Actor,
  projectId: string,
  { folder, reports }: RanTests,
): Promise<SavedResults> {
  await getProject(db, projectId);
  const at = await openFolder(db, projectId);
  if (!at) {
    throw conflict(
      `No repository is connected to this project. Run "${PRODUCT_NAME} init" in it.`,
    );
  }
  // Another copy of the repository can hold other code.
  const [here, there] = await Promise.all(
    [at.folder, folder].map((path) => realpath(path).catch(() => path)),
  );
  if (relative(here ?? "", there ?? "") !== "") {
    throw conflict(
      `This project is connected to ${at.folder}, and these tests ran in ${folder}. Run them there, or run "${PRODUCT_NAME} init" in this folder to use it from now on.`,
    );
  }

  const results = byStep(reports);
  const steps = await knownSteps(db, projectId, [...results.keys()]);
  if (steps.length === 0) return { saved: [], changed: [] };
  const features = [...new Set(steps.map((id) => id.split(".", 1)[0] ?? ""))];
  const references = await scanReferences(at.folder, features);

  const rows: (typeof testResults.$inferInsert)[] = [];
  const changed: string[] = [];
  for (const step of steps) {
    const { tests, ranAt } = results.get(step) ?? { tests: [], ranAt: 0 };
    const mine = references.filter(({ id }) => id === step);
    if (await isNewer(at.folder, mine.filter(isCode), ranAt)) {
      changed.push(step);
      continue;
    }
    rows.push({
      projectId,
      step,
      tests,
      fingerprints: fingerprintsOf(mine),
      ranAt: new Date(ranAt),
      savedAt: new Date(),
    });
  }
  const saved = rows.map(({ step }) => step);
  if (saved.length === 0) return { saved, changed };
  return change(db, actor, async (tx) => {
    await tx
      .insert(testResults)
      .values(rows)
      .onConflictDoUpdate({
        target: [testResults.projectId, testResults.step],
        set: {
          tests: sql`excluded.tests`,
          fingerprints: sql`excluded.fingerprints`,
          ranAt: sql`excluded.ran_at`,
          savedAt: sql`excluded.saved_at`,
        },
      });
    return {
      result: { saved, changed },
      event: {
        action: "tests.save",
        subjectId: projectId,
        projectId,
        detail: { steps: saved },
      },
    };
  });
}
