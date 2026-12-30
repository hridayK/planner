import { expect, test } from "vitest";
import { z } from "zod";
import example from "../../../examples/notifications.json" with {
  type: "json",
};
import { diffPlans } from "./diff.ts";
import { contentHash } from "./hash.ts";
import { type Plan, parsePlan } from "./plan.ts";
import { planText } from "./planText.ts";
import { applyProposal, asProposal, proposalShape } from "./proposal.ts";

const parsed = parsePlan(example);
if (!parsed.ok) throw new Error("The example is not valid.");
const { plan } = parsed;
const ID = "notifications.ACCESS.1";

const withNote = (test?: Plan["steps"][number]["test"]): Plan => ({
  ...plan,
  steps: plan.steps.map((step) =>
    step.id === ID && test ? { ...step, test } : step,
  ),
});
const note = { how: "Call it without a role. It is refused.", by: "test" };
const noted = withNote({ ...note, by: "test" });

test("proof.NOTE.1: an agent can send a test note, and reads it back", () => {
  const sent = z.strictObject(proposalShape).parse(asProposal(noted));
  expect(sent.steps.find(({ id }) => id === ID)?.test).toEqual(note);
  expect(applyProposal(plan, sent).plan).toEqual(noted);
  expect(parsePlan(noted)).toEqual({ ok: true, plan: noted });
  for (const wrong of [
    { ...note, how: "  " },
    { ...note, by: "nobody" },
  ]) {
    const steps = plan.steps.map((step) => ({ ...step, test: wrong }));
    expect(parsePlan({ ...plan, steps }).ok).toBe(false);
  }
});

test("proof.NOTE.2: a test note needs a new approval, and shows in Compare and in the text", async () => {
  expect(await contentHash(noted)).not.toBe(await contentHash(plan));
  const byPerson = withNote({ how: "Try it.", by: "person" });
  expect(diffPlans(plan, noted)).toMatchObject([
    {
      kind: "step",
      id: ID,
      change: "changed",
      fields: [
        { name: "How to test it", before: "", after: note.how },
        { name: "Tested by", before: "", after: "An automatic test" },
      ],
    },
  ]);
  expect(diffPlans(noted, byPerson)[0]?.fields).toHaveLength(2);
  expect(planText(noted)).toContain(
    `How to test it (an automatic test): ${note.how}`,
  );
  expect(planText(byPerson)).toContain("How to test it (a person): Try it.");
});

test("proof.NOTE.3: a plan without test notes has the same hash as before", async () => {
  // Signatures are over this hash, so it must never change for an old plan.
  expect(await contentHash(plan)).toBe(
    "7f6fa2701af910f7bbdb1e5437dc5d50869aba371e95cb577944420e26fb3f3e",
  );
  expect(planText(plan)).not.toContain("How to test it");
  expect(asProposal(plan).steps.some((step) => "test" in step)).toBe(false);
});
