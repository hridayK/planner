import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_HEADER } from "../packages/schema/src/product.ts";
import { dataFolder } from "./places.ts";

/** Shows the test server that this is one of the planner's own programs. */
async function asProgram() {
  const file = await readFile(join(dataFolder, "running.json"), "utf8");
  return {
    "x-planner-secret": JSON.parse(file).secret,
    "content-type": "application/json",
  };
}

/** Asks the test server for something, as the command line does. */
async function askLocally(
  baseURL: string,
  path: string,
  body: object,
  method = "POST",
) {
  const response = await fetch(`${baseURL}/api/local${path}`, {
    method,
    headers: await asProgram(),
    body: JSON.stringify(body),
  });
  return JSON.parse(await response.text());
}

/** Approves a revision, as "planner mcp" does after the form was answered. */
export const approveInChat = (baseURL: string, revision: string) =>
  askLocally(baseURL, `/revisions/${revision}/answer`, {
    answer: "approve",
    tool: "Claude Code",
  });

/** Tells the server where a repository is, as "planner init" does. */
export const connectFolder = (
  baseURL: string,
  projectId: string,
  folder: string,
) => askLocally(baseURL, `/projects/${projectId}/folder`, { folder }, "PUT");

/** Saves how the tests of some steps went, as "planner tests" does. */
export const saveResults = (
  baseURL: string,
  projectId: string,
  folder: string,
  outcomes: Record<string, "passed" | "failed">,
) => {
  const tests = Object.entries(outcomes).map(([id, outcome]) => ({
    name: `${id}: works`,
    outcome,
    ids: [id],
  }));
  // A little later than now, so it is surely newer than the code.
  const writtenAt = new Date(Date.now() + 5000).toISOString();
  const body = { folder, reports: [{ writtenAt, tests }] };
  return askLocally(baseURL, `/projects/${projectId}/tests`, body, "PUT");
};

/** Calls a planner tool as Claude Code, through "planner mcp". */
export async function callTool(baseURL: string, name: string, input: object) {
  const response = await fetch(`${baseURL}/mcp`, {
    method: "POST",
    headers: {
      ...(await asProgram()),
      [AGENT_HEADER]: encodeURIComponent("Claude Code"),
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: input },
    }),
  });
  const text = await response.text();
  if (!response.ok || text.includes('"isError":true')) throw new Error(text);
}
