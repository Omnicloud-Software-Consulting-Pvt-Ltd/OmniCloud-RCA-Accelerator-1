import { test } from "node:test";
import assert from "node:assert/strict";
import type { SalesforceClient } from "@/lib/salesforce/client";
import { escalateStep } from "./server/escalation";

// p15 2026-11-25 shapes: W7 Site Survey (ManualTask, In Jeopardy) assigned to a user with a Task; queue DRO Fulfilment Queue has 1 member;
// Order isn't feed-enabled ("Order is not enabled for feeds") → the post falls back to the order's account.
function fake(opts: { unassigned?: boolean } = {}) {
  const step: Record<string, unknown> = { Id: "13WSTEP", Name: "W7 Site Survey", State: "InProgress", StepType: "ManualTask", JeopardyStatus: "Overdue", AssignedToId: "005USER", AssignedTo: { Name: "Rasagna" }, OwnerId: "005USER", Owner: { Name: "Rasagna" }, TaskId: "00TTASK", FulfillmentPlanId: "13VPLAN", FulfillmentPlan: { Name: "000000008", SourceIdentifier: "801ORDER" } };
  if (opts.unassigned) Object.assign(step, { State: "FatallyFailed", StepType: "Callout", AssignedToId: null, AssignedTo: null, TaskId: null });
  const updates: [string, string, Record<string, unknown>][] = [];
  const posts: string[] = [];
  const client = {
    query: async (soql: string) => {
      if (soql.includes("FROM FulfillmentStep")) return { records: [{ ...step }] };
      if (soql.includes("FROM Group WHERE Type = 'Queue' AND Name")) return { records: soql.includes("DRO Fulfilment Queue") ? [{ Id: "00GQUEUE", Name: "DRO Fulfilment Queue" }] : [] };
      if (soql.includes("FROM User WHERE IsActive = true AND Name")) return { records: [] };
      if (soql.includes("FROM GroupMember")) return { records: [{ UserOrGroupId: "005USER" }] };
      if (soql.includes("FROM User WHERE Id IN") || soql.includes("FROM User WHERE Id = '005USER'")) return { records: [{ Id: "005USER", Name: "Rasagna" }] };
      if (soql.includes("FROM Order")) return { records: [{ Id: "801ORDER", OrderNumber: "00000129", AccountId: "001ACCT" }] };
      return { records: [] };
    },
    updateRecord: async (sob: string, id: string, f: Record<string, unknown>) => { updates.push([sob, id, f]); if (sob === "FulfillmentStep") Object.assign(step, f, { AssignedTo: { Name: "DRO Fulfilment Queue" }, Owner: { Name: "DRO Fulfilment Queue" } }); },
    request: async (path: string, o: { body: string }) => {
      assert.equal(path, "/chatter/feed-elements", "Chatter REST path — not under /connect");
      const b = JSON.parse(o.body);
      posts.push(b.subjectId);
      if (b.subjectId === "801ORDER") throw new Error("Order is not enabled for feeds");
      assert.deepEqual(b.body.messageSegments.filter((x: { type: string }) => x.type === "Mention").map((x: { id: string }) => x.id), ["005USER"]);
      return { id: "0D5POST" };
    },
  } as unknown as SalesforceClient;
  return { client, updates, posts };
}

test("escalate to a queue: step reassigned (AssignedToId + OwnerId), task left alone, queue members @mentioned on the account when the order has no feed", async () => {
  const { client, updates, posts } = fake();
  const r = await escalateStep(client, "13WSTEP", { reassignTo: "DRO Fulfilment Queue", notify: true });
  assert.deepEqual(updates, [["FulfillmentStep", "13WSTEP", { AssignedToId: "00GQUEUE", OwnerId: "00GQUEUE" }]]);
  assert.equal(r.taskReassigned, false);
  assert.deepEqual(posts, ["801ORDER", "001ACCT"]);
  assert.deepEqual(r.notified, { feedItemId: "0D5POST", postedOn: "account", mentioned: ["Rasagna"] });
  assert.equal(r.after?.assignedTo, "DRO Fulfilment Queue");
});

test("notify only on an UNASSIGNED step (failed callout) @mentions the step's owner, no reassignment", async () => {
  const { client, updates } = fake({ unassigned: true });
  const r = await escalateStep(client, "13WSTEP", { reassignTo: null, notify: true, note: "vendor 503" });
  assert.equal(updates.length, 0);
  assert.deepEqual(r.notified?.mentioned, ["Rasagna"]);
});

test("nothing chosen or a finished step is refused; an unknown target is refused before any write", async () => {
  const { client, updates } = fake();
  await assert.rejects(escalateStep(client, "13WSTEP", { reassignTo: null, notify: false }), /reassign to, notify, or both/);
  await assert.rejects(escalateStep(client, "13WSTEP", { reassignTo: "Nobody Queue", notify: true }), /No queue or active user named/);
  assert.equal(updates.length, 0);
});
