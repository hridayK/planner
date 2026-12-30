import type { StepTest, StepTrace } from "@planner/schema";

const OUTCOMES: Record<StepTest["outcome"], string> = {
  passed: "Passed",
  failed: "Failed",
  skipped: "Skipped",
};

// proof.SHOW.2
/** The tests that name a step, how they went, and when that was saved. */
export function TestList({
  trace: { tests, savedAt, outdated },
}: {
  trace: StepTrace;
}) {
  if (tests.length === 0) return null;
  return (
    <div className="space-y-1 text-sm">
      <ul className="space-y-1">
        {tests.map(({ name, outcome }, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two tests can have the same name
          <li key={index} className="break-words">
            <span className="font-medium">{OUTCOMES[outcome]}:</span> {name}
          </li>
        ))}
      </ul>
      {savedAt && (
        <p className="text-muted">
          Saved{" "}
          {new Date(savedAt).toLocaleString([], {
            dateStyle: "medium",
            timeStyle: "short",
          })}
          {outdated &&
            ". The code or its tests changed since then, so this no longer counts."}
        </p>
      )}
    </div>
  );
}
