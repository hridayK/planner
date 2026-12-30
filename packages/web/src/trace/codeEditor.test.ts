import type { CodePlace, PlanTrace } from "@planner/schema";
import { expect, test } from "vitest";
import {
  CODE_EDITORS,
  codeToOpen,
  editorFrom,
  editorLink,
  isHere,
  linkProblem,
} from "./codeEditor.ts";

const [vscode] = CODE_EDITORS;
const place = (path: string, kind: CodePlace["kind"] = "comment") => ({
  path,
  line: 7,
  kind,
  code: "",
});
const traceOf = (
  places: CodePlace[],
  about: Partial<PlanTrace> = {},
): PlanTrace => ({
  folder: "C:\\code",
  revision: 1,
  saved: true,
  problem: null,
  steps: {
    "a.B.1": {
      state: "tagged",
      fingerprints: [],
      places,
      tests: [],
      savedAt: null,
      outdated: false,
      canAccept: true,
    },
  },
  ...about,
});

test("editor.OPEN.1: the link has the file and the line, on every system", () => {
  expect(editorLink(vscode, "C:\\my code", place("src/a#b.ts"))).toBe(
    "vscode://file/C:/my%20code/src/a%23b.ts:7",
  );
  expect(editorLink(vscode, "/home/me", place("a.ts"))).toBe(
    "vscode://file/home/me/a.ts:7",
  );
  // A name that looks like a placeholder or a replacement stays a name.
  const cursor = editorFrom("cursor://file/{path}:{line}");
  expect(editorLink(cursor, "/$&", place("{line}.ts"))).toBe(
    "cursor://file/%24%26/%7Bline%7D.ts:7",
  );
});

test("editor.OPEN.4: the code opens before the tests that prove it", () => {
  const trace = traceOf([place("a.test.ts", "test"), place("a.ts")]);
  expect(codeToOpen("a.B.1", trace)).toEqual({
    folder: "C:\\code",
    place: place("a.ts"),
    others: 1,
  });
});

test("editor.OPEN.5: it says why there is no code to open", () => {
  const why = (trace: PlanTrace, id = "a.B.1") => {
    const found = codeToOpen(id, trace);
    return "reason" in found ? found.reason : null;
  };
  expect(why(traceOf([]))).toBe("No code names a.B.1 yet.");
  expect(why(traceOf([place("a.ts")]), "a.B.2")).toContain("a.B.2");
  expect(why(traceOf([], { folder: null }))).toContain("planner init");
  expect(why(traceOf([], { revision: null }))).toContain("approved");
  expect(why(traceOf([], { problem: "It moved." }))).toBe("It moved.");
});

test("editor.OPEN.6: code opens only on the computer that has it", () => {
  expect(isHere("127.0.0.1")).toBe(true);
  expect(isHere("192.168.1.5")).toBe(false);
  expect(isHere("localhost.example.com")).toBe(false);
});

test("editor.CHOICE.2: a link has to open an editor at a file and a line", () => {
  expect(linkProblem("cursor://file/{path}:{line}")).toBeNull();
  expect(linkProblem("idea://open?file={path}&line={line}")).toBeNull();
  for (const link of [
    "",
    "cursor://file/{path}",
    "cursor://file/{line}",
    "{path}:{line}",
    "https://example.com/{path}:{line}",
    "JavaScript:alert('{path}{line}')",
    "data:text/html,{path}{line}",
    "file:///{path}:{line}",
  ]) {
    expect(linkProblem(link), link).not.toBeNull();
  }
});

test("editor.CHOICE.1: VS Code is used until another editor is chosen", () => {
  expect(editorFrom(null)).toBe(vscode);
  expect(editorFrom("vscode-insiders").label).toBe("VS Code Insiders");
  expect(editorFrom("cursor://file/{path}:{line}").label).toBe("cursor");
  expect(editorFrom("javascript:{path}{line}")).toBe(vscode);
});
