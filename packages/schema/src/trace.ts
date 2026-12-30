import type { Plan, PlanStep } from "./plan.ts";

export const STEP_STATES = [
  "planned",
  "tagged",
  "tested",
  "accepted",
  "needs-review",
] as const;
export type StepState = (typeof STEP_STATES)[number];

/** What a person signs when the code does what a step says. */
export type StepAcceptance = {
  project: string;
  feature: string;
  step: string;
  text: string;
  fingerprints: string[];
  approver: string;
  acceptedAt: string;
};

export const acceptanceMessage = (it: StepAcceptance): string =>
  JSON.stringify([
    "step-acceptance-1",
    it.project,
    it.feature,
    it.step,
    it.text,
    it.fingerprints,
    it.approver,
    it.acceptedAt,
  ]);

/** A place in the code that names a step. */
export type CodePlace = {
  path: string;
  line: number;
  kind: "comment" | "test";
  /** The code there, shortened when it is long. */
  code: string;
};

/** One test that names a step, and how it went. */
export type StepTest = {
  name: string;
  outcome: "passed" | "failed" | "skipped";
};

export type StepTrace = {
  state: StepState;
  /** The code as it is now, to accept exactly what was seen. */
  fingerprints: string[];
  places: CodePlace[];
  tests: StepTest[];
  // proof.SHOW.2
  /** When these results were saved, or null when a report file has them. */
  savedAt: string | null;
  /** True when these results are about other code, so they do not count. */
  outdated: boolean;
  /** Whether there is code that a person can accept. */
  canAccept: boolean;
};

/** What the repository says about the approved plan. */
export type PlanTrace = {
  /** Where the repository is, or null when none is connected. */
  folder: string | null;
  /** The approved revision that this is about, or null when there is none. */
  revision: number | null;
  /** True when that revision is saved in the repository. */
  saved: boolean;
  steps: Record<string, StepTrace>;
  /** What could not be read, in words for a person. */
  problem: string | null;
};

// proof.VIEW.3, proof.SHOW.1
/** A step that a person tests is only done when a person accepted it. */
export const isDone = (step: PlanStep, state: StepState | undefined) =>
  state === "accepted" || (state === "tested" && step.test?.by !== "person");

/** Steps that are still part of the work. */
export const activeSteps = (plan: Plan) =>
  plan.steps.filter((step) => !step.retired);
