import { z } from "zod";
import { termSchema } from "./glossary.ts";
import { FEATURE_PATTERN, type Plan, planSchema } from "./plan.ts";
import { planFileSchema, type Thread, targetSchema } from "./planFile.ts";

// server.API.1
// What the canvas sends to the server, and what it gets back.

const words = z.string().trim().min(1, "This cannot be empty.");
const version = z.int().positive();
/** The name of a coding tool, as it calls itself. */
const tool = words.max(100);

export const requests = {
  name: z.strictObject({ name: words }),
  // agent.CHAT.2
  allowChat: z.strictObject({ allowed: z.boolean() }),
  // agent.CHAT.6
  chatAnswer: z.discriminatedUnion("answer", [
    z.strictObject({ answer: z.literal("approve"), tool }),
    z.strictObject({ answer: z.literal("changes"), tool, reason: words }),
  ]),
  newPlan: z.strictObject({
    feature: z
      .string()
      .regex(
        FEATURE_PATTERN,
        "Start with a lowercase letter, then use lowercase letters, numbers and hyphens.",
      ),
    title: words,
  }),
  /** Replacing a plan needs the version of the draft that will be lost. */
  importPlan: z.strictObject({
    file: planFileSchema,
    replaceVersion: version.optional(),
  }),
  saveDraft: z.strictObject({ version, plan: planSchema }),
  archive: z.strictObject({ archived: z.boolean() }),
  atVersion: z.strictObject({ version }),
  newThread: z.strictObject({ target: targetSchema, text: words }),
  newComment: z.strictObject({ text: words }),
  resolve: z.strictObject({ resolved: z.boolean() }),
  mayEdit: z.strictObject({
    projectId: z.uuid(),
    branch: words,
    commit: words,
  }),
  /** The ID comes from a repository that was connected on another computer. */
  newProject: z.strictObject({ name: words, id: z.uuid().optional() }),
  folder: z.strictObject({ folder: words }),
  // proof.SAVE.1
  testResults: z.strictObject({
    /** The repository that the tests ran in. */
    folder: words,
    reports: z
      .array(
        z.strictObject({
          /** When the report was written, so after its tests ran. */
          writtenAt: z.iso.datetime(),
          tests: z.array(
            z.strictObject({
              name: z.string(),
              outcome: z.enum(["passed", "failed", "skipped"]),
              ids: z.array(z.string()),
            }),
          ),
        }),
      )
      .min(1),
  }),
  accept: z.strictObject({ step: words, fingerprints: z.array(z.string()) }),
  newTerm: termSchema,
  editTerm: z.strictObject({ version, entry: termSchema }),
};

export type RanTests = z.infer<typeof requests.testResults>;
/** Which steps had their test results saved. */
export type SavedResults = {
  saved: string[];
  /** Steps whose code changed after the tests ran, so nothing was saved. */
  changed: string[];
};

export type ChatAnswer = z.infer<typeof requests.chatAnswer>;

/** What the form in the chat asks, and the one revision it is about. */
export type ChatForm = { revisionId: string; number: number; message: string };

export type Person = { id: string; name: string };

export type PlanSummary = {
  id: string;
  feature: string;
  title: string;
  /** The number of the newest revision, or null when none was submitted. */
  revision: number | null;
  /** True when any revision was approved, so the plan cannot be deleted. */
  approved: boolean;
  archived: boolean;
};

export type ProjectSummary = {
  id: string;
  name: string;
  /** Whether "planner init" connected a repository to it. */
  connected: boolean;
  /** Whether its plans can be approved in a form in the chat. */
  chatApproval: boolean;
  plans: PlanSummary[];
};

export type RevisionSummary = {
  id: string;
  number: number;
  contentHash: string;
  createdAt: string;
  approvals: {
    approver: string;
    approvedAt: string;
    /** The coding tool where it was approved, or null for the planner page. */
    chatTool: string | null;
  }[];
};

export type PlanView = {
  id: string;
  project: { id: string; name: string };
  draft: { version: number; plan: Plan };
  /** True when the draft says something the newest revision does not. */
  changed: boolean;
  /** Newest first. */
  revisions: RevisionSummary[];
  threads: Thread[];
};

export type AuditEvent = {
  id: string;
  actor: { kind: "person" | "agent"; id: string; name: string };
  action: string;
  planId: string | null;
  subjectId: string;
  detail: Record<string, unknown>;
  createdAt: string;
};

export type RevisionView = {
  id: string;
  planId: string;
  number: number;
  contentHash: string;
  plan: Plan;
};

/** Where approved plans are saved, and who could read them there. */
export type RepositoryView = {
  folder: string | null;
  /** "local" means that it has no address that others can reach. */
  visibility: "local" | "private" | "public" | "unknown";
};

/** An approval, and what happened when it was saved in the repository. */
export type ApprovalAnswer = {
  id: string;
  files: string[];
  /** Why it was not saved. The approval counts anyway. */
  problem: string | null;
};

/** Whether code may be edited now, and why. */
export type EditAnswer = { allowed: boolean; reason: string };

/** The body of every failed request. */
export type ApiProblem = {
  code:
    | "invalid"
    | "forbidden"
    | "not-found"
    | "conflict"
    | "exists"
    | "failed";
  message: string;
  errors?: { path: string; message: string }[];
  /** With "exists": the plan that is already there. */
  existing?: { planId: string; title: string; version: number };
};
