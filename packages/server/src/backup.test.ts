import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePlanFile } from "@planner/schema";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import example from "../../../examples/notifications.json" with {
  type: "json",
};
import { agentCalled } from "./agents.ts";
import { type Actor, listEvents } from "./audit.ts";
import {
  type Backup,
  LEFT_OUT,
  parseBackup,
  readBackup,
  restoreFolder,
} from "./backup.ts";
import { replyToThread, startThread } from "./comments.ts";
import { type Database, migrationsFolder, openDatabase } from "./database.ts";
import { addTerm, listSuggestions, suggestTerm } from "./glossary.ts";
import { approveRevision, getPlan, importPlan, submitDraft } from "./plans.ts";
import { createProject, localPerson } from "./projects.ts";
import { KEY_FILE, openSigner } from "./signing.ts";
import { testResults } from "./tables.ts";
import { declarePatch, startPlan } from "./work.ts";

const parsed = parsePlanFile(example);
if (!parsed.ok) throw new Error("The example is not valid.");
const file = parsed.file;

let folder: string;
let db: Database;
let close: () => Promise<void>;
let me: Actor;
let planId: string;
let saved: Backup;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "planner-backup-"));
  ({ db, close } = await openDatabase("memory"));
  me = { kind: "person", id: (await localPerson(db)).id };
  const signer = await openSigner(db, me.id, folder);
  const agent = await agentCalled(db, "Claude Code");
  const projectId = (await createProject(db, me, "P")).id;
  planId = (await importPlan(db, me, projectId, file, undefined)).id;
  await submitDraft(db, me, planId, 1);
  const [revision] = (await getPlan(db, planId)).revisions;
  await approveRevision(db, me, signer, revision?.id ?? "");
  const target = { kind: "node", id: "api" } as const;
  const thread = await startThread(db, me, planId, target, "Why? é 🙂");
  await replyToThread(db, agent, thread.id, "It keeps the order.");
  const term = { term: "Topic", meaning: "A stream.", otherNames: ["Topics"] };
  await addTerm(db, me, projectId, term);
  const other = { term: "Queue", meaning: "A list.", otherNames: [] };
  await suggestTerm(db, agent, projectId, other);
  const feature = file.plan.feature;
  const place = { projectId, branch: "main" };
  await startPlan(db, me, { ...place, feature, title: "T" });
  await declarePatch(db, me, { ...place, commit: "none", reason: "Typo" });
  await db.insert(testResults).values({
    projectId,
    step: "notifications.ACCESS.1",
    tests: [{ name: "It works", outcome: "passed" }],
    fingerprints: ["f"],
    ranAt: new Date(),
  });
  saved = parseBackup(JSON.stringify(await readBackup(db)));
});
afterAll(async () => {
  await close();
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

test("backup.DATA.1, proof.KEEP.1: a restore gives identical records, and approvals still verify", async () => {
  // A new table must be filled above, or left out on purpose.
  const empty = Object.keys(saved.tables).filter(
    (name) => saved.tables[name]?.length === 0,
  );
  expect(empty).toEqual([]);
  const all = await db.execute(
    sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
  );
  const names = (all as unknown as { rows: { tablename: string }[] }).rows;
  expect([...Object.keys(saved.tables), ...LEFT_OUT].sort()).toEqual(
    names.map(({ tablename }) => tablename).sort(),
  );
  expect(JSON.stringify(saved)).not.toContain("PRIVATE KEY");

  const target = join(folder, "restored");
  await restoreFolder(target, saved);
  await expect(readFile(join(target, KEY_FILE))).rejects.toThrow("ENOENT");
  const restored = await openDatabase(target);
  try {
    expect((await readBackup(restored.db)).tables).toEqual(saved.tables);
    const before = await getPlan(db, planId);
    expect(before.revisions[0]?.approvals).toHaveLength(1);
    expect(await getPlan(restored.db, planId)).toEqual(before);
    // The same person goes on, with a new key and new records at the end.
    expect((await localPerson(restored.db)).id).toBe(me.id);
    await openSigner(restored.db, me.id, target);
    await startThread(
      restored.db,
      me,
      planId,
      { kind: "node", id: "api" },
      "Later",
    );
    const { threads, revisions } = await getPlan(restored.db, planId);
    expect(threads.at(-1)?.comments[0]?.text).toBe("Later");
    expect(revisions[0]?.approvals).toHaveLength(1);
  } finally {
    await restored.close();
  }
  await expect(restoreFolder(target, saved)).rejects.toThrow(
    "already has data",
  );
});

/** How many migrations there were before test results were saved. */
const WITHOUT_RESULTS = 13;

test("proof.KEEP.2: a backup from before test results keeps every plan and approval", async () => {
  const { test_results: _, ...tables } = saved.tables;
  const old = { ...saved, migrations: WITHOUT_RESULTS, tables };
  const target = join(folder, "without-results");
  await restoreFolder(target, parseBackup(JSON.stringify(old)));
  const restored = await openDatabase(target);
  try {
    expect((await readBackup(restored.db)).tables).toEqual({
      ...tables,
      test_results: [],
    });
    // An approval is only listed when its signature still fits.
    const plan = await getPlan(restored.db, planId);
    expect(plan.revisions[0]?.approvals).toHaveLength(1);
  } finally {
    await restored.close();
  }
});

/** How many migrations there were when agents had tokens and browsers signed in. */
const WITH_TOKENS = 12;

test("agent.CONNECT.5, agent.LOCAL.4: a backup from when agents had tokens keeps every author", async () => {
  const { agents = [], test_results: _, ...tables } = saved.tables;
  const old = {
    ...saved,
    migrations: WITH_TOKENS,
    tables: {
      ...tables,
      agent_tokens: agents.map((agent) => ({
        ...agent,
        created_by: me.id,
        token_hash: "hash-of-a-token",
        revoked_at: null,
      })),
    },
  };
  const target = join(folder, "with-tokens");
  await restoreFolder(target, parseBackup(JSON.stringify(old)));
  const restored = await openDatabase(target);
  try {
    const now = await readBackup(restored.db);
    expect(now.tables).toEqual({ ...tables, agents, test_results: [] });
    expect(JSON.stringify(now)).not.toContain("hash-of-a-token");
    const plan = await getPlan(restored.db, planId);
    expect(plan.threads[0]?.comments.map(({ author }) => author)).toEqual([
      "You",
      "Claude Code",
    ]);
    // An approval is only listed when its signature still fits.
    expect(plan.revisions[0]?.approvals).toMatchObject([{ approver: "You" }]);
    const projectId = plan.project.id;
    expect(await listSuggestions(restored.db, projectId)).toMatchObject([
      { term: "Queue", suggestedBy: "Claude Code" },
    ]);
    const events = await listEvents(restored.db, { projectId });
    expect(
      events.find(({ action }) => action === "comment.reply")?.actor,
    ).toMatchObject({ kind: "agent", name: "Claude Code" });
  } finally {
    await restored.close();
  }
});

test("agent.LOCAL.4: updating removes saved sign-ins, and keeps the person and the key", async () => {
  const old = await firstMigrations(WITH_TOKENS);
  const target = join(folder, "signed-in");
  const before = await openDatabase(target, old);
  const person = await localPerson(before.db);
  await openSigner(before.db, person.id, target);
  await before.db.execute(sql`UPDATE people SET name = 'Someone'`);
  await before.db.execute(sql`
    INSERT INTO sessions (person_id, token_hash, expires_at)
    VALUES (${person.id}, 'h', now() + interval '1 day')`);
  await before.close();
  const key = await readFile(join(target, KEY_FILE), "utf8");

  const after = await openDatabase(target);
  try {
    expect(await localPerson(after.db)).toMatchObject({
      id: person.id,
      name: "Someone",
    });
    await openSigner(after.db, person.id, target);
    expect(await readFile(join(target, KEY_FILE), "utf8")).toBe(key);
    const left = await after.db.execute(
      sql`SELECT to_regclass('sessions') AS a, to_regclass('agent_tokens') AS b`,
    );
    expect(left).toMatchObject({ rows: [{ a: null, b: null }] });
  } finally {
    await after.close();
  }
});

/** The database as it was made with the first migrations only. */
async function firstMigrations(count: number): Promise<string> {
  const old = join(folder, `migrations-${count}`);
  await cp(migrationsFolder, old, { recursive: true });
  const journalFile = join(old, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalFile, "utf8"));
  journal.entries = journal.entries.slice(0, count);
  await writeFile(journalFile, JSON.stringify(journal));
  return old;
}

test("backup.DATA.1: a backup from an earlier version is brought up to date", async () => {
  const project = {
    id: crypto.randomUUID(),
    name: "Old",
    created_at: "2026-12-01T10:00:00.123456+00:00",
  };
  const target = join(folder, "from-old");
  await restoreFolder(target, {
    ...saved,
    migrations: 1,
    tables: { projects: [project] },
  });
  const { db, close } = await openDatabase(target);
  try {
    const { tables } = await readBackup(db);
    expect(tables.projects).toEqual([
      { ...project, deleted_at: null, chat_approval: false },
    ]);
    expect(tables.work).toEqual([]);
  } finally {
    await close();
  }
});

test("backup.DATA.1: a bad file changes nothing", async () => {
  const text = JSON.stringify(saved);
  expect(() => parseBackup(text.slice(0, -9))).toThrow("not a backup");
  expect(() => parseBackup('{"version":1}')).toThrow("not a backup");
  expect(() => parseBackup(text.replace('"version":1', '"version":2'))).toThrow(
    "newer version",
  );
  expect(() =>
    parseBackup(JSON.stringify({ ...saved, tables: { other: [] } })),
  ).toThrow("unknown records: other");

  const target = join(folder, "bad");
  await mkdir(target);
  await expect(
    restoreFolder(target, { ...saved, migrations: 999 }),
  ).rejects.toThrow("newer version");
  const plans = [{ id: "not an ID" }];
  await expect(
    restoreFolder(target, { ...saved, tables: { plans } }),
  ).rejects.toThrow();
  await expect(readFile(join(target, "running.json"))).rejects.toThrow();
  await expect(
    readFile(join(target, "database", "PG_VERSION")),
  ).rejects.toThrow("ENOENT");
});
