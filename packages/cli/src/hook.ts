import { resolve } from "node:path";
import { checkEdit } from "./editCheck.ts";

type ToolCall = {
  cwd?: string;
  tool_input?: { file_path?: string; notebook_path?: string };
};

const decide = (permissionDecision: "deny" | "ask", reason: string) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision,
    permissionDecisionReason: reason,
  },
});

// agent.HOOK.1
/**
 * Decides on an edit that Claude Code is about to make. Null means there is no
 * objection. It never says "allow", because that would skip the questions
 * Claude Code asks on its own. When it cannot know, the person decides.
 */
export async function preEdit(input: string) {
  const ask = (why: string) =>
    decide(
      "ask",
      `${why} So it is not known whether this edit has an approved plan. Allow it anyway?`,
    );
  let path: string | undefined;
  try {
    const { tool_input, cwd }: ToolCall = JSON.parse(input);
    const file = tool_input?.file_path ?? tool_input?.notebook_path;
    path = file ? resolve(cwd ?? process.cwd(), file) : cwd;
  } catch {
    return ask("The edit could not be read.");
  }
  if (!path) return ask("The edit names no file.");
  const verdict = await checkEdit([path]);
  if (verdict.answer === "allowed") return null;
  return verdict.answer === "refused"
    ? decide("deny", verdict.reason)
    : ask(verdict.reason);
}
