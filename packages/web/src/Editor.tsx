import {
  type GlossaryTerm,
  type PlanTrace,
  type PlanView,
  planText,
  type RevisionSummary,
  requestedChanges,
  type TermSuggestion,
} from "@planner/schema";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useReactFlow } from "@xyflow/react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, api, messageOf } from "./api.ts";
import { approvedBy } from "./approvedBy.ts";
import { CanvasTools } from "./canvas/CanvasTools.tsx";
import { autoLayout, NODE_HEIGHT, NODE_WIDTH } from "./canvas/layout.ts";
import { fitOptions, PlanCanvas } from "./canvas/PlanCanvas.tsx";
import { Write } from "./comments/Comments.tsx";
import { Compare } from "./compare/Compare.tsx";
import { Details } from "./details/Details.tsx";
import {
  DraftSaver,
  type SaveStatus,
  saveOnLeaving,
} from "./edit/draftSaver.ts";
import {
  addLink,
  addNode,
  canConnect,
  deleteLink,
  deleteNode,
  moveNode,
} from "./edit/edits.ts";
import { useHistory } from "./edit/history.ts";
import { GlossaryProvider } from "./glossary/Explained.tsx";
import { GlossaryPanel } from "./glossary/GlossaryPanel.tsx";
import { Icon } from "./icons.tsx";
import { MenuGroup, MenuItem, MoreMenu } from "./MoreMenu.tsx";
import { useNarrow } from "./narrow.ts";
import { newId } from "./newId.ts";
import { Outline } from "./outline/Outline.tsx";
import { download } from "./planFiles.ts";
import {
  changesPath,
  goTo as openPage,
  planPath,
  useVersions,
} from "./route.ts";
import { SidePanel, usePanel } from "./SidePanel.tsx";
import { type SideTab, SideTabs } from "./SideTabs.tsx";
import { ShortcutList } from "./shortcuts/ShortcutList.tsx";
import { useShortcuts } from "./shortcuts/shortcuts.ts";
import type { Target } from "./target.ts";
import { TestPlan } from "./testPlan/TestPlan.tsx";
import { ThemePicker } from "./theme/ThemePicker.tsx";
import {
  codeToOpen,
  editorLink,
  isHere,
  NOT_HERE,
  useCodeEditor,
} from "./trace/codeEditor.ts";
import { EditorPicker } from "./trace/EditorPicker.tsx";
import { approvalWarning } from "./trace/warning.ts";
import { Alert, Button, Link } from "./ui.tsx";

type EditorProps = {
  view: PlanView;
  /** Shows the plan again as the server has it now. */
  onReload: () => Promise<void>;
};

const NO_TERMS: GlossaryTerm[] = [];
const NO_SUGGESTIONS: TermSuggestion[] = [];

const SAVE_LABEL: Record<SaveStatus, string> = {
  saved: "Saved",
  saving: "Saving",
  offline: "Not saved. Trying again.",
  conflict: "Not saved",
};

function revisionLabel({ revisions, changed, threads }: PlanView): string {
  const [newest] = revisions;
  if (!newest) return "Not submitted yet";
  if (changed) return `Edited since revision ${newest.number}`;
  if (requestedChanges(threads, newest.id)) {
    return `Revision ${newest.number}, changes requested`;
  }
  const by = approvedBy(newest);
  return `Revision ${newest.number}, ${by ? `approved by ${by}` : "not approved"}`;
}

export function Editor({ view, onReload }: EditorProps) {
  const { id: planId, threads } = view;
  const [newest] = view.revisions;
  const request =
    !view.changed && newest && requestedChanges(threads, newest.id);
  const canApprove =
    !view.changed && newest?.approvals.length === 0 && !request;
  const canSubmit = view.changed || !newest;
  const [requesting, setRequesting] = useState(false);
  // Only the first draft is used. Later ones would undo what is typed here.
  const history = useHistory(view.draft.plan);
  const { present: plan, edit, undo, redo } = history;
  const queries = useQueryClient();
  const refresh = () =>
    queries.invalidateQueries({ queryKey: ["plan", planId] });
  const [saver] = useState(
    () =>
      new DraftSaver({
        ...view.draft,
        send: (version, now) => api.saveDraft(planId, version, now),
        isConflict: (error) =>
          error instanceof ApiError && error.problem.code === "conflict",
      }),
  );
  const saving = useSyncExternalStore(saver.subscribe, () => saver.status);
  const [problem, setProblem] = useState<string | null>(null);
  const versions = useVersions();
  const [drawing, setDrawing] = useState<"graph" | "text" | "tests">("graph");
  const mode = versions ? "compare" : drawing;
  function setMode(next: typeof mode) {
    if (next !== "compare") {
      setDrawing(next);
      if (versions) openPage(planPath(planId));
    } else if (newest) {
      // Right after an edit, the server has not said yet that it differs.
      const waiting =
        saver.status !== "saved" ||
        queries.isFetching({ queryKey: ["plan", planId] }) > 0;
      const to = view.changed || waiting ? "draft" : String(newest.number);
      openPage(changesPath(planId, { to, from: null }));
    }
  }
  const [tab, setTab] = useState<SideTab>("details");
  const [openedTerm, setOpenedTerm] = useState<{ id: string } | null>(null);
  const narrow = useNarrow();
  const [outlineOpen, setOutlineOpen] = usePanel("outline");
  const [sideOpen, setSideOpen] = usePanel("details");
  const projectId = view.project.id;
  const { data: terms = NO_TERMS } = useQuery({
    queryKey: ["glossary", projectId],
    queryFn: () => api.glossary(projectId),
  });
  const { data: suggestions = NO_SUGGESTIONS } = useQuery({
    queryKey: ["glossary", projectId, "suggestions"],
    queryFn: () => api.suggestions(projectId),
  });
  // Read again when the window gets focus, so it follows edits of the code.
  const { data: trace } = useQuery({
    queryKey: ["trace", planId],
    queryFn: () => api.trace(planId),
  });
  const [approving, setApproving] = useState(false);
  const approveReady = saving === "saved" && !approving;
  const [listing, setListing] = useState(false);
  const requestBox = useRef<HTMLElement>(null);
  const [selected, setSelected] = useState<Target | null>(null);
  const [focus, setFocus] = useState<Target | null>(null);
  const flow = useReactFlow();
  const codeEditor = useCodeEditor();
  /** Why the code of a step did not open. */
  const [notOpened, setNotOpened] = useState<string | null>(null);

  function goTo(target: Target) {
    setNotOpened(null);
    setSelected(target);
    setFocus({ ...target });
  }

  function tidy() {
    edit((now) => ({ ...now, layout: autoLayout(now) }));
    requestAnimationFrame(() => flow.fitView(fitOptions));
  }

  function addAtCentre() {
    const box = document.querySelector("main")?.getBoundingClientRect();
    if (!box) return;
    const centre = flow.screenToFlowPosition({
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
    });
    const id = `node-${newId()}`;
    const at = {
      x: centre.x - NODE_WIDTH / 2,
      y: centre.y - NODE_HEIGHT / 2,
    };
    edit((now) => addNode(now, id, at));
    goTo({ kind: "node", id });
  }

  useEffect(() => saver.change(plan), [saver, plan]);

  // Each save can change whether the draft differs from its revision.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh is new each time
  useEffect(() => {
    if (saving === "saved") refresh();
  }, [saving]);

  // Saves what is left when leaving for another page of the app, and warns
  // before the browser closes with unsaved work.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (saver.status !== "saved") event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      saveOnLeaving(planId, saver);
    };
  }, [saver, planId]);

  /** Runs a request, then shows its result or what went wrong. */
  async function attempt(work: () => Promise<unknown>): Promise<boolean> {
    try {
      await work();
      setProblem(null);
      return true;
    } catch (error) {
      setProblem(messageOf(error));
      return false;
    } finally {
      await Promise.all([
        refresh(),
        queries.invalidateQueries({ queryKey: ["glossary", projectId] }),
      ]);
      // Not waited for, because it reads the whole repository.
      queries.invalidateQueries({ queryKey: ["trace", planId] });
    }
  }

  /** Stops what comes next when the last edits could not be saved. */
  async function saveFirst() {
    if (await saver.flush()) return;
    throw new ApiError({
      code: "failed",
      message: "Your last edits are not saved yet, so nothing was done.",
    });
  }

  const submit = () =>
    attempt(async () => {
      await saveFirst();
      await api.submit(planId, saver.version);
    });

  // approve.SIGN.1
  /**
   * Approves what is on screen, which is only possible without new edits. With
   * alwaysAsk it asks first even when there is nothing to warn about.
   */
  async function approve(revision: RevisionSummary, alwaysAsk = false) {
    const open = threads.filter((thread) => !thread.resolved).length;
    setApproving(true);
    let notSaved: string | null = null;
    const done = await attempt(async () => {
      const place = await api.repository(planId);
      const question =
        approvalWarning(revision.number, open, place) ??
        (alwaysAsk ? `Approve revision ${revision.number}?` : null);
      if (question && !window.confirm(question)) return;
      await saveFirst();
      notSaved = (await api.approve(revision.id)).problem;
    });
    setApproving(false);
    if (done && notSaved) {
      setProblem(
        `The plan is approved, but could not be saved in the repository. ${notSaved}`,
      );
    }
  }

  async function discard() {
    const question = `Discard every edit since revision ${view.revisions[0]?.number}? This cannot be undone.`;
    if (!window.confirm(question)) return;
    const done = await attempt(async () => {
      await saveFirst();
      await api.discard(planId, saver.version);
    });
    if (done) await onReload();
  }

  useEffect(() => {
    if (mode === "compare") return; // Nothing can be edited then.
    function onKeyDown(event: KeyboardEvent) {
      const at = event.target as HTMLElement;
      if (at.closest("input, textarea, select")) return;
      if (event.ctrlKey || event.metaKey) return;
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      const onCanvas = at === document.body || at.closest("main");
      if (!selected || selected.kind === "step" || !onCanvas) return;
      const { id } = selected;
      edit((now) =>
        selected.kind === "node" ? deleteNode(now, id) : deleteLink(now, id),
      );
      setSelected(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, selected, edit]);

  // canvas.PHONE.1
  /** On a phone the panels cover the canvas, so one opens only when needed. */
  function select(target: Target | null) {
    setNotOpened(null);
    setSelected(target);
    if (!narrow) return;
    setTab("details");
    setSideOpen(target !== null);
  }
  function fromOutline(target: Target) {
    goTo(target);
    if (narrow) setOutlineOpen(false);
  }

  /** Also opens the panel the tabs are in, when that is hidden. */
  function openTab(next: SideTab) {
    setOpenedTerm(null);
    setTab(next);
    setSideOpen(true);
  }
  // glossary.VIEW.2
  function openTerm({ id }: GlossaryTerm) {
    openTab("glossary");
    setOpenedTerm({ id });
  }

  // editor.OPEN.1, editor.OPEN.4, editor.OPEN.5, editor.OPEN.6
  /** Opens the code of a step in the person's editor, or says why not. */
  async function openCode(stepId: string) {
    if (!isHere()) {
      setNotOpened(NOT_HERE);
      return;
    }
    let known: PlanTrace;
    try {
      // Reading a large repository takes a moment after the page opens.
      known =
        trace ??
        (await queries.ensureQueryData({
          queryKey: ["trace", planId],
          queryFn: () => api.trace(planId),
        }));
    } catch (error) {
      setNotOpened(messageOf(error));
      return;
    }
    const found = codeToOpen(stepId, known);
    if ("reason" in found) {
      setNotOpened(found.reason);
      return;
    }
    setNotOpened(null);
    if (found.others > 0) openTab("details");
    // The system starts the editor, and this page stays open.
    window.location.href = editorLink(codeEditor, found.folder, found.place);
  }

  const exportPlan = () => download({ plan, comments: threads });
  const onGraph = mode === "graph";
  const canDraw = onGraph && !narrow;
  // toolbar.KEYS.1, toolbar.KEYS.2, toolbar.KEYS.3
  useShortcuts({
    submit: canSubmit && submit,
    request: canApprove && (() => setRequesting(true)),
    // toolbar.KEYS.4
    approve: canApprove && approveReady && (() => approve(newest, true)),
    addNode: canDraw && addAtCentre,
    tidy: canDraw && tidy,
    undo: onGraph && undo,
    redo: onGraph && redo,
    details: onGraph && (() => openTab("details")),
    glossary: onGraph && (() => openTab("glossary")),
    openCode:
      onGraph && selected?.kind === "step" && (() => openCode(selected.id)),
    text: () => setMode(mode === "text" ? "graph" : "text"),
    // history.OPEN.3
    compare:
      newest && (() => setMode(mode === "compare" ? "graph" : "compare")),
    export: exportPlan,
    list: () => setListing(true),
  });

  // What is typed next belongs in the box, and not to the shortcuts.
  useEffect(() => {
    if (requesting) requestBox.current?.querySelector("textarea")?.focus();
  }, [requesting]);

  return (
    <div className="flex h-full flex-col bg-page text-ink">
      {/* toolbar.BAR.1, toolbar.BAR.4 */}
      <header className="flex items-center gap-2 max-md:flex-wrap border-b border-line px-4 py-2 [&>button]:shrink-0 [&>button]:whitespace-nowrap max-md:[&>button:not([popovertarget])]:flex-auto max-md:[&>button]:px-2">
        {/* canvas.HOME.2 */}
        <Link
          to="/"
          aria-label="All plans"
          title="All plans"
          className="mr-1 flex size-9 shrink-0 items-center justify-center rounded-md hover:bg-hover"
        >
          <Icon name="back" />
        </Link>
        <div className="mr-auto min-w-0 max-md:w-[calc(100%-6rem)]">
          <h1 className="truncate font-semibold">{plan.title}</h1>
          <p className="truncate text-xs text-muted">
            {revisionLabel(view)} ·{" "}
            <span role="status">{SAVE_LABEL[saving]}</span>
          </p>
        </div>
        <MoreMenu>
          <MenuGroup label="View">
            {mode !== "text" && (
              <MenuItem shortcut="text" onClick={() => setMode("text")}>
                Show text
              </MenuItem>
            )}
            {/* proof.VIEW.1 */}
            {mode !== "tests" && (
              <MenuItem onClick={() => setMode("tests")}>Test plan</MenuItem>
            )}
            {mode !== "compare" && newest && (
              <MenuItem shortcut="compare" onClick={() => setMode("compare")}>
                Compare
              </MenuItem>
            )}
            <MenuItem shortcut="list" onClick={() => setListing(true)}>
              Keyboard shortcuts
            </MenuItem>
          </MenuGroup>
          <MenuGroup label="Plan">
            <MenuItem shortcut="export" onClick={exportPlan}>
              Export
            </MenuItem>
            {view.changed && view.revisions.length > 0 && (
              <MenuItem onClick={discard}>Discard edits</MenuItem>
            )}
          </MenuGroup>
          {isHere() && (
            <MenuGroup label="Code editor">
              <EditorPicker />
            </MenuGroup>
          )}
          <MenuGroup label="Theme">
            <ThemePicker />
          </MenuGroup>
        </MoreMenu>
        {/* toolbar.BAR.3 */}
        {mode !== "graph" && (
          <Button
            {...(mode !== "tests" && { shortcut: mode })}
            onClick={() => setMode("graph")}
          >
            Show graph
          </Button>
        )}
        {canSubmit && (
          <Button kind="main" shortcut="submit" onClick={submit}>
            Submit
          </Button>
        )}
        {canApprove && (
          <Button
            shortcut="request"
            aria-expanded={requesting}
            onClick={() => setRequesting(!requesting)}
          >
            Request changes
          </Button>
        )}
        {canApprove && (
          <Button
            kind="main"
            shortcut="approve"
            onClick={() => approve(newest)}
            disabled={!approveReady}
          >
            Approve
          </Button>
        )}
        {trace?.folder && trace.revision && !trace.saved && (
          // toolbar.BAR.2: only the next step is filled.
          <Button
            kind={canSubmit || canApprove ? "normal" : "main"}
            onClick={() => attempt(() => api.saveToRepository(planId))}
          >
            Save to repository
          </Button>
        )}
      </header>
      {listing && <ShortcutList onClose={() => setListing(false)} />}
      {saving === "conflict" && (
        <Alert message="This plan was changed somewhere else after you opened it. Your edits since then are not saved.">
          <Button onClick={() => download({ plan, comments: threads })}>
            Export my copy
          </Button>
          <Button onClick={onReload}>Load the newest</Button>
        </Alert>
      )}
      {problem && (
        <Alert message={problem}>
          <Button onClick={() => setProblem(null)}>Dismiss</Button>
        </Alert>
      )}
      {notOpened && (
        <div className="flex items-center gap-3 border-b border-line bg-surface px-4 py-2 text-sm">
          <p role="alert" className="mr-auto">
            {notOpened}
          </p>
          <Button onClick={() => setNotOpened(null)}>Dismiss</Button>
        </div>
      )}
      {canApprove && requesting && (
        <section
          ref={requestBox}
          aria-label="Request changes"
          className="space-y-2 border-b border-line bg-surface px-4 py-3"
        >
          <Write
            label={`What should change in revision ${newest.number}?`}
            action="Send request"
            onSend={async (text) => {
              const target = { kind: "revision", id: newest.id } as const;
              const sent = await attempt(() =>
                api.comment(planId, target, text),
              );
              if (sent) setRequesting(false);
              return sent;
            }}
          />
        </section>
      )}
      {request && (
        <section
          aria-label="Changes requested"
          className="flex items-center gap-4 border-b border-line bg-changed max-md:flex-wrap px-4 py-2 text-sm text-on-changed"
        >
          <p className="mr-auto line-clamp-3 whitespace-pre-wrap">
            <span className="font-semibold">You asked for changes:</span>{" "}
            {request.comments[0]?.text}
          </p>
          <p className="shrink-0">Now ask Claude Code to check the plan.</p>
          <Button
            className="shrink-0 text-ink"
            onClick={() => attempt(() => api.resolve(request.id, true))}
          >
            Withdraw
          </Button>
        </section>
      )}
      {versions ? (
        <GlossaryProvider terms={terms}>
          <Compare
            planId={planId}
            chosen={versions}
            revisions={view.revisions}
            draft={view.changed ? plan : null}
          />
        </GlossaryProvider>
      ) : mode === "tests" ? (
        <GlossaryProvider terms={terms}>
          <TestPlan
            plan={plan}
            trace={trace}
            onSelect={(id) => {
              setDrawing("graph");
              goTo({ kind: "step", id });
            }}
          />
        </GlossaryProvider>
      ) : mode === "text" ? (
        <main className="min-h-0 flex-1 overflow-y-auto">
          <pre className="mx-auto max-w-3xl px-6 py-8 font-sans whitespace-pre-wrap">
            {planText(plan)}
          </pre>
        </main>
      ) : (
        <GlossaryProvider terms={terms} onOpen={openTerm}>
          <div className="relative flex min-h-0 flex-1">
            <SidePanel
              side="left"
              label="outline"
              covered={sideOpen}
              open={outlineOpen}
              onChange={setOutlineOpen}
            >
              <Outline
                plan={plan}
                selected={selected}
                onSelect={fromOutline}
                onOpenCode={openCode}
              />
            </SidePanel>
            <div className="@container relative min-w-0 flex-1">
              <main className="h-full">
                <PlanCanvas
                  plan={plan}
                  threads={threads}
                  selected={selected}
                  onSelect={select}
                  traces={trace?.steps}
                  onOpenCode={openCode}
                  focus={focus}
                  onMove={(id, to) => edit((now) => moveNode(now, id, to))}
                  canConnect={(from, to) => canConnect(plan, from, to)}
                  onConnect={(from, to) => {
                    const id = `link-${newId()}`;
                    edit((now) => addLink(now, id, from, to));
                    setSelected({ kind: "link", id });
                  }}
                />
              </main>
              {!narrow && (
                <CanvasTools
                  onAdd={addAtCentre}
                  onTidy={tidy}
                  onUndo={history.canUndo ? undo : undefined}
                  onRedo={history.canRedo ? redo : undefined}
                />
              )}
            </div>
            <SidePanel
              side="right"
              label="side panel"
              news={
                suggestions.length > 0
                  ? `${suggestions.length} suggested`
                  : undefined
              }
              covered={outlineOpen && !sideOpen}
              open={sideOpen}
              onChange={setSideOpen}
            >
              <SideTabs
                tab={tab}
                onChange={openTab}
                suggested={suggestions.length}
                glossary={
                  <GlossaryPanel
                    opened={openedTerm}
                    onBack={() => openTab("details")}
                    terms={terms}
                    suggestions={suggestions}
                    actions={{
                      add: (entry) =>
                        attempt(() => api.addTerm(projectId, entry)),
                      update: ({ id, version }, entry) =>
                        attempt(() => api.updateTerm(id, version, entry)),
                      remove: ({ id, version }) =>
                        attempt(() => api.deleteTerm(id, version)),
                      accept: ({ id }) => attempt(() => api.acceptTerm(id)),
                      dismiss: ({ id }) => attempt(() => api.dismissTerm(id)),
                    }}
                  />
                }
                details={
                  <Details
                    plan={plan}
                    selected={selected}
                    onSelect={setSelected}
                    onEdit={edit}
                    threads={threads}
                    revisions={view.revisions}
                    trace={trace}
                    onAccept={(step, seen) =>
                      attempt(() => api.acceptStep(planId, step, seen))
                    }
                    comments={{
                      start: (target, text) =>
                        attempt(() => api.comment(planId, target, text)),
                      reply: (id, text) => attempt(() => api.reply(id, text)),
                      resolve: (id, resolved) =>
                        attempt(() => api.resolve(id, resolved)),
                    }}
                  />
                }
              />
            </SidePanel>
          </div>
        </GlossaryProvider>
      )}
    </div>
  );
}
