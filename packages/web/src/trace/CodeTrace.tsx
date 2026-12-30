import type { PlanTrace, StepTrace } from "@planner/schema";
import { Button } from "../ui.tsx";
import { editorLink, inOrder, isHere, useCodeEditor } from "./codeEditor.ts";
import { StateLabel } from "./StateLabel.tsx";
import { TestList } from "./TestList.tsx";

const HELP: Record<StepTrace["state"], string> = {
  planned: "No code names this step yet.",
  tagged: "The code names this step, but no passing test proves it yet.",
  tested: "A passing test names this step.",
  accepted: "A person checked this code.",
  "needs-review": "The step or its code changed after it was accepted.",
};

// trace.VIEW.1
/** What the code has for one step, and a way to accept it. */
export function CodeTrace({
  folder,
  trace,
  onAccept,
}: {
  folder: string;
  trace: StepTrace;
  onAccept: () => void;
}) {
  const editor = useCodeEditor();
  const here = isHere();
  return (
    <section aria-label="Code" className="space-y-3 text-sm">
      <h3 className="flex items-center gap-2 font-semibold">
        Code <StateLabel state={trace.state} />
      </h3>
      <p className="text-muted">{HELP[trace.state]}</p>
      {inOrder(trace.places).map(({ path, line, code }) => (
        <div key={`${path}:${line}`}>
          {/* editor.CHOICE.3, editor.OPEN.6: without href it is only text. */}
          <a
            className={`font-mono text-xs break-all ${here ? "underline" : ""}`}
            {...(here && {
              href: editorLink(editor, folder, { path, line }),
              title: `Open in ${editor.label}`,
            })}
          >
            {path}:{line}
          </a>
          <pre className="mt-1 max-h-60 overflow-auto rounded-md border border-line bg-surface p-2 text-xs">
            {code}
          </pre>
        </div>
      ))}
      <TestList trace={trace} />
      {trace.canAccept && <Button onClick={onAccept}>Accept this code</Button>}
    </section>
  );
}

/** Where the code of a plan is, and whether the plan is saved with it. */
export function RepositoryInfo({
  trace: { folder, problem, revision, saved },
}: {
  trace: PlanTrace;
}) {
  return (
    <section aria-label="Repository" className="space-y-2 text-sm">
      <h3 className="font-semibold">Repository</h3>
      {folder ? (
        <p className="font-mono text-xs break-all">{folder}</p>
      ) : (
        <p className="text-muted">
          None is connected. Run <code>planner init</code> in the repository to
          save approved plans there and see which steps are built.
        </p>
      )}
      {problem && <p>{problem}</p>}
      {folder && !problem && revision && (
        <p className="text-muted">
          {saved
            ? `Revision ${revision} is saved there.`
            : `Revision ${revision} is not saved there yet.`}
        </p>
      )}
    </section>
  );
}
