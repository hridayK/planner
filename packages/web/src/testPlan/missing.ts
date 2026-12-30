import { isDone, type PlanStep, type StepTrace } from "@planner/schema";

// proof.VIEW.2, proof.VIEW.3
/**
 * What a step still needs before it counts as tested. Without a trace, only
 * the plan is known, so nothing is said about its code.
 */
export function missingOf(
  step: PlanStep,
  trace: StepTrace | undefined,
): string[] {
  const missing: string[] = [];
  if (!step.test) missing.push("No test note");
  if (!trace) return missing;
  const done = isDone(step, trace.state);
  const { places, tests, outdated } = trace;
  if (!outdated && tests.some(({ outcome }) => outcome === "failed")) {
    missing.push("A test fails");
  } else if (step.test?.by === "person") {
    if (!done) missing.push("Not accepted by a person yet");
  } else if (!places.some(({ kind }) => kind === "test")) {
    missing.push("No test");
  } else if (!done) {
    missing.push(
      trace.state === "needs-review"
        ? "Has to be accepted again"
        : places.some(({ kind }) => kind === "comment")
          ? "No passing result for the code as it is now"
          : "No code",
    );
  }
  return missing;
}
