import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { PRODUCT_NAME } from "@planner/schema/product";
import { codexGroup } from "./codex.ts";
import { readIfThere, readSetting } from "./repository.ts";
import {
  editJson,
  editSection,
  editToml,
  type Json,
  part,
  readSettings,
  TOML_SECTION,
  tomlState,
} from "./settings.ts";

/** One file that a coding tool needs. */
export type ToolFile = {
  part: "connection" | "skill" | "hook" | "instructions";
  file: string;
  /** What is in it now, or null when it is not there. */
  before: string | null;
  /** The text it should have. It throws when it cannot be changed safely. */
  edit: () => string;
  /** What a person changed in it, which is kept. */
  note?: () => string | null;
};

export type Tool = {
  name: string;
  files: (root: string) => Promise<ToolFile[]>;
  /** What a person has to do or copy after the files are there. */
  after?: string;
  /** What nobody can see from the files. */
  unseen: string;
};

const SKILL = "visual-plan/SKILL.md";
const bin = fileURLToPath(new URL("./bin.ts", import.meta.url));
const shipped = (file: string) =>
  readIfThere(fileURLToPath(new URL(`../${file}`, import.meta.url)));
const plain = (text: string | null) => text?.replaceAll("\r\n", "\n");

// agent.SKILL.1, agent.SKILL.2, agent.SKILL.3, agent.SKILL.4, agent.SKILL.5
// proof.SKILL.1, proof.SKILL.2
// The rules are in this file, and tests/skill.test.ts proves them.
/**
 * The skill in the folder where a tool looks. When the repository already has it
 * in the other folder, that text is used, so both hold the same.
 */
async function skillFile(root: string, folder: ".claude" | ".agents") {
  const at = (name: string) => `${name}/skills/${SKILL}`;
  const other = folder === ".claude" ? ".agents" : ".claude";
  const [own, copy, ours] = await Promise.all([
    readSetting(root, at(folder)),
    readSetting(root, at(other)),
    shipped(`skills/${SKILL}`),
  ]);
  const differ = [
    { file: at(folder), text: own },
    { file: at(other), text: copy },
  ].filter(({ text }) => text !== null && plain(text) !== plain(ours));
  const file: ToolFile = {
    part: "skill",
    file: at(folder),
    before: own,
    edit: () => own ?? copy ?? ours ?? "",
    note: () =>
      differ.length > 0
        ? `Your ${differ.map((one) => one.file).join(" and ")} differs from the one that comes with ${PRODUCT_NAME}. To get the new one, delete yours and run this again.`
        : null,
  };
  return file;
}

/** What a person reads when they changed a connection themselves. */
const changed = (file: string, text: string) =>
  `"${PRODUCT_NAME}" in ${file} was changed by someone, so it was kept. If the tools of ${PRODUCT_NAME} do not work, replace it with:\n${text}`;

/** The command that finds the planner. It holds no path of this computer. */
const connection = { type: "stdio", command: PRODUCT_NAME, args: ["mcp"] };

/**
 * Whether a connection is exactly as this program wrote it before, when agents
 * still needed a token.
 */
function isEarlier(server: Json): boolean {
  const { type, url, headers, headersHelper, ...rest } = server;
  const helper = `${PRODUCT_NAME} hook mcp-headers || echo {}`;
  const variable = `\${${PRODUCT_NAME.toUpperCase()}_TOKEN}`;
  return (
    type === "http" &&
    /^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(String(url)) &&
    isDeepStrictEqual(headers, { Authorization: `Bearer ${variable}` }) &&
    (headersHelper === undefined || headersHelper === helper) &&
    Object.keys(rest).length === 0
  );
}

// agent.TOKEN.4
/** Adds the connection, or replaces the one this program made earlier. */
function withServer(json: Json): Json {
  const servers = part(json, "mcpServers");
  const old = servers[PRODUCT_NAME];
  if (old !== undefined && !isEarlier(part(servers, PRODUCT_NAME))) return json;
  return { ...json, mcpServers: { ...servers, [PRODUCT_NAME]: connection } };
}

type Group = {
  matcher?: unknown;
  hooks?: { args?: unknown; command?: unknown }[];
};

/** Adds a hook before edits, or corrects the one this program made earlier. */
const withHook =
  (
    group: Group,
    isOurs: (hook: { args?: unknown; command?: unknown }) => boolean,
  ) =>
  (json: Json): Json => {
    const hooks = part(json, "hooks");
    const groups = (hooks.PreToolUse ?? []) as Group[];
    if (!Array.isArray(groups)) throw new Error('"PreToolUse" is not a list');
    const at = groups.findIndex((one) => one?.hooks?.some?.(isOurs));
    const current = groups[at];
    let next = group;
    // Only replace our handler. The group can include other commands.
    if (current?.hooks) {
      if (current.matcher !== group.matcher && current.hooks.length > 1) {
        throw new Error("another hook shares a different matcher");
      }
      const installed = group.hooks ?? [];
      next = {
        ...current,
        ...group,
        hooks: current.hooks.flatMap((hook) =>
          isOurs(hook) ? installed : [hook],
        ),
      };
    }
    const PreToolUse = at < 0 ? [...groups, next] : groups.with(at, next);
    return { ...json, hooks: { ...hooks, PreToolUse } };
  };

const claude: Tool = {
  name: "Claude Code",
  unseen: `whether you allowed the ${PRODUCT_NAME} connection. Run /mcp in Claude Code to see it`,
  async files(root) {
    const file = ".mcp.json";
    const settings = ".claude/settings.local.json";
    const [mcp, hook, skill] = await Promise.all([
      readSetting(root, file),
      readSetting(root, settings),
      skillFile(root, ".claude"),
    ]);
    const editMcp = () => editJson(mcp, file, withServer);
    const group = {
      matcher: "Edit|Write|NotebookEdit",
      hooks: [
        {
          type: "command",
          command: process.execPath,
          args: [bin, "hook", "pre-edit"],
          timeout: 30,
          // Without this, an edit goes through when the check cannot start.
          onFailure: "block",
        },
      ],
    };
    const isOurs = ({ args }: { args?: unknown }) =>
      Array.isArray(args) && args.slice(-2).join(" ") === "hook pre-edit";
    return [
      {
        part: "connection",
        file,
        before: mcp,
        edit: editMcp,
        note: () => {
          const servers = readSettings(editMcp())?.mcpServers as Json;
          return isDeepStrictEqual(servers[PRODUCT_NAME], connection)
            ? null
            : changed(file, `"${PRODUCT_NAME}": ${JSON.stringify(connection)}`);
        },
      },
      {
        part: "hook",
        file: settings,
        before: hook,
        edit: () => editJson(hook, settings, withHook(group, isOurs)),
      },
      skill,
    ];
  },
};

// agent.CODEX.1
const codex: Tool = {
  name: "Codex",
  // agent.CODEX.3
  after: [
    "Codex: the hook does nothing until you trust it, and edits are not checked until then.",
    "  1. Start Codex in this repository, and trust the project when it asks.",
    `  2. Type /hooks in Codex, open the ${PRODUCT_NAME} hook and trust it.`,
    "  Codex asks for the second step again whenever the hook changes.",
  ].join("\n"),
  unseen:
    "whether you trust the project and the hook in Codex. The hook does nothing until you do. Type /hooks in Codex to see it",
  async files(root) {
    const file = ".codex/config.toml";
    const hooks = ".codex/hooks.json";
    const [config, hook, skill] = await Promise.all([
      readSetting(root, file),
      readSetting(root, hooks),
      skillFile(root, ".agents"),
    ]);
    const isOurs = ({ command }: { command?: unknown }) =>
      command === `${PRODUCT_NAME} hook codex` ||
      String(command).startsWith(`${PRODUCT_NAME} hook codex || echo `);
    return [
      {
        part: "connection",
        file,
        before: config,
        edit: () => editToml(config, file),
        note: () =>
          config !== null && tomlState(config) === "changed"
            ? changed(file, TOML_SECTION)
            : null,
      },
      {
        part: "hook",
        file: hooks,
        before: hook,
        edit: () => editJson(hook, hooks, withHook(codexGroup, isOurs)),
      },
      skill,
    ];
  },
};

const openCodeConnection = { type: "local", command: [PRODUCT_NAME, "mcp"] };

// agent.OPENCODE.1
const opencode: Tool = {
  name: "OpenCode",
  unseen: 'whether OpenCode loaded the plugin. Run "opencode plugin list"',
  async files(root) {
    const names = [
      "opencode.json",
      "opencode.jsonc",
      ".opencode/opencode.json",
      ".opencode/opencode.jsonc",
    ];
    const pluginFile = `.opencode/plugins/${PRODUCT_NAME}.js`;
    const [configs, own, ours, skill] = await Promise.all([
      Promise.all(names.map((name) => readSetting(root, name))),
      readSetting(root, pluginFile),
      shipped(`opencode/${PRODUCT_NAME}.js`),
      skillFile(root, ".agents"),
    ]);
    // The one that already has the connection, or else the first one there.
    const serverIn = (text: string | null) => {
      const mcp = text === null ? null : readSettings(text)?.mcp;
      const servers = (mcp as Json | undefined)?.servers as Json | undefined;
      return servers?.[PRODUCT_NAME];
    };
    const found = configs.findIndex((text) => serverIn(text) !== undefined);
    const there = configs.findIndex((text) => text !== null);
    const at = Math.max(found >= 0 ? found : there, 0);
    const file = names[at] ?? "opencode.json";
    const config = configs[at] ?? null;
    const add = (json: Json): Json => {
      const mcp = part(json, "mcp");
      const servers = part(mcp, "servers");
      if (servers[PRODUCT_NAME] !== undefined) return json;
      const next = { ...servers, [PRODUCT_NAME]: openCodeConnection };
      return { ...json, mcp: { ...mcp, servers: next } };
    };
    // A person can take the file over by removing its first line.
    const isOurs = own === null || own.startsWith("// Added by");
    return [
      {
        part: "connection",
        file,
        before: config,
        edit: () =>
          editJson(config, file, add, {
            $schema: "https://opencode.ai/config.json",
          }),
        note: () => {
          const server = serverIn(config);
          return server === undefined ||
            isDeepStrictEqual(server, openCodeConnection)
            ? null
            : changed(
                file,
                `"${PRODUCT_NAME}": ${JSON.stringify(openCodeConnection)}`,
              );
        },
      },
      {
        part: "hook",
        file: pluginFile,
        before: own,
        edit: () =>
          isOurs && plain(own) !== plain(ours) ? (ours ?? "") : (own ?? ""),
        note: () =>
          isOurs
            ? null
            : `Your ${pluginFile} is not the one that comes with ${PRODUCT_NAME}, so it was kept, and edits may not be checked. To get ours, delete yours and run this again.`,
      },
      skill,
    ];
  },
};

const INSTRUCTIONS = `## Planning with ${PRODUCT_NAME}

Code in this repository is edited only with an approved plan or a declared patch.
Before you change anything, read \`.agents/skills/${SKILL}\` and
follow it. It says when a change needs a plan, how to send one with the
\`${PRODUCT_NAME}\` tools, and when to stop for a person to approve it.

If you have no \`${PRODUCT_NAME}\` tools, stop and tell the person.`;

// agent.OTHER.1
const other: Tool = {
  name: "Other tools",
  after: [
    `Other tools: add this connection to the settings of your coding tool. The name of the outer key can differ, so look it up in its guide to MCP:`,
    JSON.stringify(
      {
        mcpServers: {
          [PRODUCT_NAME]: { command: PRODUCT_NAME, args: ["mcp"] },
        },
      },
      null,
      2,
    ),
    "Nothing stops such a tool from editing without a plan. The commit check can catch it later: add --commit-check.",
  ].join("\n"),
  unseen:
    "whether your tool has the connection, and whether it follows AGENTS.md. Nothing checks its edits",
  async files(root) {
    const file = "AGENTS.md";
    const [before, skill] = await Promise.all([
      readSetting(root, file),
      skillFile(root, ".agents"),
    ]);
    return [
      {
        part: "instructions",
        file,
        before,
        edit: () => editSection(before, file, INSTRUCTIONS),
      },
      skill,
    ];
  },
};

export const tools = { claude, codex, opencode, other };
export type ToolId = keyof typeof tools;
