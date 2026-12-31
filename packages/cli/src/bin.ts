#!/usr/bin/env node
import { existsSync } from "node:fs";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { PRODUCT_NAME } from "@planner/schema/product";
import { AlreadyRunning, DEFAULT_PORT, dataFolder } from "@planner/server";
import { Command, InvalidArgumentError } from "commander";
import type { BackupOptions } from "./backup.ts";
import type { CheckCommand } from "./check.ts";
import type { InitOptions } from "./init.ts";
import type { ToolId } from "./tools.ts";

const webFolder = fileURLToPath(new URL("../../web/dist", import.meta.url));

function toPort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new InvalidArgumentError("Use a number from 0 to 65535.");
  }
  return port;
}

type StartCommand = {
  port: number;
  canvasAt?: string;
};

const program = new Command(PRODUCT_NAME).description(
  "A visual planner for coding agents.",
);

// server.START.1, agent.LOCAL.1
program
  .command("start")
  .description("Run the server and the canvas on this computer.")
  .option("-p, --port <number>", "the port to use", toPort, DEFAULT_PORT)
  .option(
    "--canvas-at <host>",
    "the canvas is served at this address instead, while developing",
  )
  .action(async (options: StartCommand) => {
    if (!options.canvasAt && !existsSync(webFolder)) {
      program.error('The canvas is not built yet. Run "pnpm build" first.');
    }
    try {
      const { start } = await import("@planner/server/start");
      const server = await start({
        folder: dataFolder(),
        port: options.port,
        ...(options.canvasAt
          ? { canvasHost: options.canvasAt }
          : { webFolder }),
      });
      for (const signal of ["SIGINT", "SIGTERM"] as const) {
        process.once(signal, async () => {
          await server.close();
          process.exit(0);
        });
      }
      console.log(`${PRODUCT_NAME} is running at ${server.canvas}`);
      console.log("Open that address in your browser. Press Ctrl+C to stop.");
    } catch (error) {
      if (error instanceof AlreadyRunning) {
        console.log(error.message);
        return;
      }
      if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
        program.error(
          `Port ${options.port} is used by another program. Choose another with --port.`,
        );
      }
      throw error;
    }
  });

const TOOLS: ToolId[] = ["claude", "codex", "opencode", "other"];

function toTools(value: string): ToolId[] {
  const names = value.split(",").map((name) => name.trim().toLowerCase());
  const known = TOOLS.filter((tool) => names.includes(tool));
  if (names.some((name) => !TOOLS.includes(name as ToolId))) {
    throw new InvalidArgumentError(`Use one or more of: ${TOOLS.join(",")}`);
  }
  return known;
}

// agent.INIT.1, agent.TOOLS.1
program
  .command("init [folder]")
  .description("Connect a Git repository to a project and to coding tools.")
  .option("--project <name>", "use this project instead of making one")
  .option(
    "--for <tools>",
    `the coding tools to set up, such as claude,codex (${TOOLS.join(", ")})`,
    toTools,
    ["claude"],
  )
  .option("--commit-check", "also refuse commits without an approved plan")
  .action(async (folder = ".", options: InitOptions) => {
    const { init } = await import("./init.ts");
    for (const line of await init(folder, options)) console.log(line);
  });

// agent.DOCTOR.1
program
  .command("doctor [folder]")
  .description("Say what is set up for each coding tool, and how to fix it.")
  .action(async (folder = ".") => {
    const { doctor } = await import("./doctor.ts");
    const { healthy, said } = await doctor(folder);
    for (const line of said) console.log(line);
    if (!healthy) process.exitCode = 1;
  });

// backup.DATA.1
program
  .command("backup [file]")
  .description("Write every record to one file.")
  .option("--include-key", "also include the private key that signs approvals")
  .action(async (file: string | undefined, options: BackupOptions) => {
    const { backup } = await import("./backup.ts");
    for (const line of await backup(file, options)) console.log(line);
  });
program
  .command("restore <file>")
  .description("Load a backup into an empty data folder.")
  .action(async (file: string) => {
    const { restore } = await import("./backup.ts");
    for (const line of await restore(file)) console.log(line);
  });

// trace.CHECK.1
program
  .command("check [folder]")
  .description("Compare the code with the approved plans. Needs no server.")
  .option("--report <file...>", "JUnit reports of the tests that ran")
  .option("--trust <commit>", "trust only the keys in this commit")
  .option("--summary <file>", "also add the result to this Markdown file")
  .option("--code-at <url>", "where the summary links to for code")
  .action(async (folder = ".", options: CheckCommand) => {
    const { check } = await import("./check.ts");
    if (!(await check(folder, options))) process.exitCode = 1;
  });

// agent.CONNECT.1
program
  .command("mcp")
  .description("Connect a coding tool, which starts this on its own.")
  .action(async () => {
    const [{ serveAgent }, { findPlanner }] = await Promise.all([
      import("@planner/server/agentConnection"),
      import("./connection.ts"),
    ]);
    serveAgent(findPlanner);
  });

// proof.SAVE.1, proof.SAVE.2
program
  .command("tests <reports...>")
  .description("Save the results of JUnit reports for the steps they name.")
  .action(async (reports: string[]) => {
    const { saveTests } = await import("./tests.ts");
    const { said, complete } = await saveTests(reports);
    for (const line of said) console.log(line);
    if (!complete) process.exitCode = 1;
  });

const hook = program
  .command("hook")
  .description("What coding tools and Git run on their own.");

// agent.HOOK.1
hook
  .command("pre-edit")
  .description("Decide on an edit by Claude Code, given on standard input.")
  .action(async () => {
    const { preEdit } = await import("./hook.ts");
    const answer = await preEdit(await text(process.stdin));
    if (answer) console.log(JSON.stringify(answer));
  });
hook
  .command("codex")
  .description("Decide on a patch by Codex, given on standard input.")
  .option(
    "--config",
    "Print the Codex hook configuration without reading a patch.",
  )
  .action(async ({ config }: { config?: boolean }) => {
    const { beforePatch, codexGroup } = await import("./codex.ts");
    if (config) {
      console.log(
        JSON.stringify({ hooks: { PreToolUse: [codexGroup] } }, null, 2),
      );
      return;
    }
    const answer = await beforePatch(await text(process.stdin));
    if (answer) console.log(answer);
  });
hook
  .command("opencode")
  .description("Decide on an edit by OpenCode, given on standard input.")
  .action(async () => {
    const { beforeTool } = await import("./opencode.ts");
    console.log(JSON.stringify(await beforeTool(await text(process.stdin))));
  });
hook
  .command("commit")
  .description("Decide on a commit in this folder.")
  .action(async () => {
    const { beforeCommit } = await import("./commit.ts");
    const reason = await beforeCommit(process.cwd());
    if (!reason) return;
    console.error(reason);
    process.exitCode = 1;
  });

try {
  await program.parseAsync();
} catch (error) {
  program.error(error instanceof Error ? error.message : String(error));
}
