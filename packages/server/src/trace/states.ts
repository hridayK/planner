import {
  acceptanceMessage,
  activeSteps,
  type Plan,
  type StepState,
  type StepTest,
  verifySignature,
} from "@planner/schema";
import { type Acceptance, keyName, type Reader, readKey } from "./files.ts";
import type { TestResult } from "./junit.ts";
import type { Reference } from "./scan.ts";

export type StepReport = {
  id: string;
  text: string;
  state: StepState;
  references: Reference[];
  tests: TestResult[];
  fingerprints: string[];
  /** Whether there is code for it that is more than an empty function. */
  hasCode: boolean;
};

/** Comments outside of tests, which say where a step is built. */
export const isCode = (reference: Reference) =>
  reference.kind === "comment" && !reference.isTest;

export const fingerprintsOf = (references: Reference[]) =>
  references
    .filter(isCode)
    .map(({ block }) => block?.fingerprint ?? "")
    .filter(Boolean)
    .sort();

export type StepResults = {
  /** What counts for the state of the step. */
  counted: TestResult[];
  /** What to show, also when it does not count. */
  shown: StepTest[];
  savedAt: string | null;
  outdated: boolean;
};
type Saved = {
  tests: StepTest[];
  fingerprints: string[];
  ranAt: Date;
  savedAt: Date;
};

// proof.STATE.1, proof.STATE.2, proof.STATE.3
/** Chooses between the saved results of a step and those in report files. */
export function resultsOf(
  id: string,
  references: Reference[],
  saved: Saved | undefined,
  inFiles: (TestResult & { ranAt: Date })[],
): StepResults {
  const files = inFiles.filter(({ ids }) => ids.includes(id));
  const oldest = Math.min(...files.map(({ ranAt }) => ranAt.getTime()));
  const newer = files.length > 0 && (!saved || oldest > saved.ranAt.getTime());
  if (newer || !saved) {
    return {
      counted: files.map((test) => ({ ...test, ids: [id] })),
      shown: files,
      savedAt: null,
      outdated: false,
    };
  }
  // Older report files are not used in place of saved results that no longer
  // count, because they are about even older code.
  const mine = references.filter((reference) => reference.id === id);
  const counts =
    mine.some(({ kind }) => kind === "test") &&
    fingerprintsOf(mine).join() === saved.fingerprints.join();
  return {
    counted: counts ? saved.tests.map((test) => ({ ...test, ids: [id] })) : [],
    shown: saved.tests,
    savedAt: saved.savedAt.toISOString(),
    outdated: !counts,
  };
}

// trace.STATE.1
/** Works out how far each step of a plan is. */
export function stepReports(
  plan: Plan,
  references: Reference[],
  tests: TestResult[],
  accepted: Acceptance[],
): StepReport[] {
  return activeSteps(plan).map(({ id, text }) => {
    const mine = references.filter((reference) => reference.id === id);
    const results = tests.filter((test) => test.ids.includes(id));
    const fingerprints = fingerprintsOf(mine);
    const tagged = mine.some(isCode);
    const hasCode = mine.some(
      (reference) => isCode(reference) && reference.block?.empty === false,
    );
    const passes =
      results.some(({ outcome }) => outcome === "passed") &&
      !results.some(({ outcome }) => outcome === "failed");
    const acceptance = accepted.find((one) => one.id === id);
    let state: StepState = "planned";
    if (tagged) state = hasCode && passes ? "tested" : "tagged";
    if (tagged && acceptance) {
      // New words in the plan need a new look, just like new code.
      const same =
        acceptance.text === text &&
        acceptance.fingerprints.join() === fingerprints.join();
      state = same ? "accepted" : "needs-review";
    }
    return {
      id,
      text,
      state,
      references: mine,
      tests: results,
      fingerprints,
      hasCode,
    };
  });
}

/** Whether a person really accepted this step, with a key that is trusted. */
export async function isAcceptance(
  plan: Pick<Plan, "project" | "feature">,
  acceptance: Acceptance,
  keys: Reader,
): Promise<boolean> {
  const key = await readKey(keys, acceptance.key);
  if (!key || key.approver !== acceptance.approver) return false;
  if (keyName(key.publicKey) !== acceptance.key) return false;
  const { id, text, fingerprints, approver, acceptedAt } = acceptance;
  const message = acceptanceMessage({
    project: plan.project,
    feature: plan.feature,
    step: id,
    text,
    fingerprints,
    approver,
    acceptedAt,
  });
  return verifySignature(message, acceptance.signature, key.publicKey);
}
