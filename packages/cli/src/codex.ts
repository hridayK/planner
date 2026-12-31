import { isAbsolute, resolve } from "node:path";
import { PRODUCT_NAME } from "@planner/schema/product";
import { checkEdit, refusal } from "./editCheck.ts";
import { filesInPatch } from "./patch.ts";

type ToolCall = {
  tool_name?: unknown;
  cwd?: unknown;
  tool_input?: { command?: unknown };
};

/**
 * What Codex reads as a refusal. It is plain ASCII, because PowerShell can
 * change other letters on their way to Codex.
 */
const deny = (reason: string) =>
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  }).replace(
    /[^ -~]/g,
    (letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

// agent.CODEX.1, agent.CODEX.2
/**
 * Decides on a patch that Codex is about to apply. Null means there is no
 * objection. Codex cannot ask the person from here, so it refuses whenever the
 * answer is not known.
 */
export async function beforePatch(input: string): Promise<string | null> {
  let call: ToolCall | null = null;
  try {
    call = JSON.parse(input);
  } catch {
    // Refused below, like a patch that cannot be read.
  }
  const patch = call?.tool_input?.command;
  const files = typeof patch === "string" ? filesInPatch(patch) : null;
  if (
    !files ||
    typeof call?.cwd !== "string" ||
    !isAbsolute(call.cwd) ||
    (call.tool_name !== undefined && call.tool_name !== "apply_patch")
  ) {
    return deny(
      "The patch could not be read, so it is not known which files it changes. Send it again as one plain patch.",
    );
  }
  const folder = call.cwd;
  const reason = refusal(
    await checkEdit(files.map((file) => resolve(folder, file))),
  );
  return reason === null ? null : deny(reason);
}

const NOT_FOUND = `The ${PRODUCT_NAME} command was not found or failed, so this edit was refused. Stop and ask the person to check that ${PRODUCT_NAME} doctor works in a new terminal.`;

// agent.CODEX.2
/**
 * The hook for .codex/hooks.json. It names no path, so every computer can use
 * it. Codex lets an edit through when a hook fails, so the hook answers by
 * itself when there is no planner command, and onFailure covers the rest.
 *
 * On Windows, Codex can run it with cmd, PowerShell or Bash. The command has no
 * $ and no double quotes inside the quoted part, so all three read it the same.
 */
export const codexHook = {
  type: "command",
  command: `${PRODUCT_NAME} hook codex || echo '${deny(NOT_FOUND)}'`,
  commandWindows: `powershell -NoProfile -Command "try { ${PRODUCT_NAME} hook codex } catch { ConvertTo-Json -Compress @{ hookSpecificOutput = @{ hookEventName = 'PreToolUse'; permissionDecision = 'deny'; permissionDecisionReason = '${NOT_FOUND}' } } }"`,
  onFailure: "block",
  statusMessage: "Checking for an approved plan",
};

export const codexGroup = { matcher: "apply_patch", hooks: [codexHook] };
