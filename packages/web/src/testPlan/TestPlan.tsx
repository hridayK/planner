import {
  activeSteps,
  isDone,
  type Plan,
  type PlanStep,
  type PlanTrace,
  type StepTrace,
  TESTED_BY,
} from "@planner/schema";
import { useState } from "react";
import { Explained } from "../glossary/Explained.tsx";
import { StateLabel } from "../trace/StateLabel.tsx";
import { TestList } from "../trace/TestList.tsx";
import { missingOf } from "./missing.ts";

type TestPlanProps = {
  plan: Plan;
  trace: PlanTrace | undefined;
  /** Shows a step on the canvas. */
  onSelect: (stepId: string) => void;
};

// proof.VIEW.1, proof.VIEW.2, proof.VIEW.4
/** How each step of a plan is tested, and what is still missing. */
export function TestPlan({ plan, trace, onSelect }: TestPlanProps) {
  const [onlyMissing, setOnlyMissing] = useState(false);
  const traces = trace?.steps ?? {};
  const all = activeSteps(plan);
  const done = all.filter((step) => isDone(step, traces[step.id]?.state));
  const shown = onlyMissing
    ? all.filter((step) => missingOf(step, traces[step.id]).length > 0)
    : all;
  const parts = plan.nodes
    .map((node) => ({
      node,
      steps: shown.filter(({ nodeId }) => nodeId === node.id),
    }))
    .filter(({ steps }) => steps.length > 0);

  return (
    <main aria-label="Test plan" className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-8 px-4 py-6">
        <header className="space-y-3">
          <h2 className="text-lg font-semibold">Test plan</h2>
          <p>
            {done.length} of {all.length} steps are tested or accepted.
          </p>
          {trace && !trace.revision && (
            <p className="text-sm text-muted">
              {trace.problem ??
                "Tests and their results show here when the plan is approved and a repository is connected."}
            </p>
          )}
          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-accent"
              checked={onlyMissing}
              onChange={(event) => setOnlyMissing(event.target.checked)}
            />
            Only steps that miss something
          </label>
        </header>
        {parts.length === 0 && (
          <p role="status">
            {all.length === 0
              ? "This plan has no steps yet."
              : "No step misses anything."}
          </p>
        )}
        {parts.map(({ node, steps }) => (
          <section key={node.id} aria-label={node.title} className="space-y-3">
            <h3 className="font-semibold">{node.title}</h3>
            <ul className="space-y-3">
              {steps.map((step) => (
                <StepTests
                  key={step.id}
                  step={step}
                  trace={traces[step.id]}
                  onSelect={onSelect}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </main>
  );
}

function StepTests({
  step,
  trace,
  onSelect,
}: {
  step: PlanStep;
  trace: StepTrace | undefined;
  onSelect: (stepId: string) => void;
}) {
  const missing = missingOf(step, trace);
  return (
    <li className="space-y-2 rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          title="Show on the canvas"
          className="min-w-0 text-left font-mono text-xs break-all underline"
          onClick={() => onSelect(step.id)}
        >
          {step.id}
        </button>
        <StateLabel state={trace?.state} />
      </div>
      <p>
        <Explained text={step.text} />
      </p>
      {step.test && (
        <div className="text-sm">
          <p className="font-medium">
            How to test it · {TESTED_BY[step.test.by]}
          </p>
          <p className="whitespace-pre-wrap text-muted">
            <Explained text={step.test.how} />
          </p>
        </div>
      )}
      {trace && <TestList trace={trace} />}
      {missing.length > 0 && (
        <p className="text-sm">
          <span className="font-medium">Missing:</span> {missing.join(". ")}
        </p>
      )}
    </li>
  );
}
