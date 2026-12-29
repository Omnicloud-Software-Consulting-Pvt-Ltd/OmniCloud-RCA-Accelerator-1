import type { SalesforceClient } from "@/lib/salesforce/client";
import { soqlEscape } from "@/lib/salesforce/client";
import { idList, s } from "@/lib/usage/server/soql";
import { DroInputError } from "./route";

/**
 * Jeopardy ESCALATION — Salesforce's FulfillmentStepJeopardyRule only flags a late step (EstimatedDuration / JeopardyThreshold →
 * FulfillmentStep.JeopardyStatus); it has no notify or reassign action (p15 2026-11-25 describe: no escalation fields). So the app
 * escalates: REASSIGN = FulfillmentStep.AssignedToId + OwnerId (both updateable; a user also gets the step's Task), NOTIFY = a Chatter post
 * on the order (or the step) @mentioning the new assignee — or every user in the queue — which Salesforce delivers as a notification.
 */
type Row = Record<string, unknown>;
export interface EscalationTarget { id: string; name: string; kind: "queue" | "user" }
export interface EscalationResult {
  step: { id: string; name: string | null; state: string | null; jeopardyStatus: string | null };
  before: { assignedTo: string | null; owner: string | null };
  after: { assignedTo: string | null; owner: string | null } | null;
  taskReassigned: boolean;
  notified: { feedItemId: string; postedOn: string; mentioned: string[] } | null;
  notes: string[];
}

const DONE = /^(Completed|Skipped)$/i;

/** Queues (that can own DRO steps) and active standard users — the choices for Reassign. Read-only. */
export async function escalationTargets(client: SalesforceClient): Promise<EscalationTarget[]> {
  const [queues, users] = await Promise.all([
    client.query<Row>("SELECT Id, Name FROM Group WHERE Type = 'Queue' ORDER BY Name LIMIT 200"),
    client.query<Row>("SELECT Id, Name FROM User WHERE IsActive = true AND UserType = 'Standard' ORDER BY Name LIMIT 200"),
  ]);
  return [...queues.records.map(r => ({ id: s(r, "Id")!, name: s(r, "Name") ?? "", kind: "queue" as const })), ...users.records.map(r => ({ id: s(r, "Id")!, name: s(r, "Name") ?? "", kind: "user" as const }))];
}

async function resolveTarget(client: SalesforceClient, v: string): Promise<EscalationTarget> {
  const val = v.trim();
  if (/^00G[a-zA-Z0-9]{12,15}$/.test(val) || /^005[a-zA-Z0-9]{12,15}$/.test(val)) {
    const sob = val.startsWith("00G") ? "Group" : "User";
    const r = (await client.query<Row>(`SELECT Id, Name FROM ${sob} WHERE Id = ${idList([val])} LIMIT 1`)).records[0];
    if (!r) throw new DroInputError(`No ${sob === "Group" ? "queue" : "user"} with Id ${val} in this org.`);
    return { id: s(r, "Id")!, name: s(r, "Name") ?? val, kind: sob === "Group" ? "queue" : "user" };
  }
  const q = (await client.query<Row>(`SELECT Id, Name FROM Group WHERE Type = 'Queue' AND Name = '${soqlEscape(val)}' LIMIT 2`)).records;
  if (q.length === 1) return { id: s(q[0], "Id")!, name: s(q[0], "Name")!, kind: "queue" };
  const u = (await client.query<Row>(`SELECT Id, Name FROM User WHERE IsActive = true AND Name = '${soqlEscape(val)}' LIMIT 2`)).records;
  if (u.length === 1) return { id: s(u[0], "Id")!, name: s(u[0], "Name")!, kind: "user" };
  throw new DroInputError(q.length + u.length > 1 ? `"${val}" matches more than one queue / user — pick it from the list.` : `No queue or active user named "${val}" in this org.`);
}

/** Users to @mention: the user itself, or the users in the queue (direct members). */
async function mentionees(client: SalesforceClient, target: EscalationTarget | null, fallbackUserOrQueue: string | null): Promise<{ id: string; name: string }[]> {
  const id = target?.id ?? fallbackUserOrQueue;
  if (!id) return [];
  if (id.startsWith("005")) {
    const r = (await client.query<Row>(`SELECT Id, Name FROM User WHERE Id = ${idList([id])} LIMIT 1`)).records[0];
    return r ? [{ id: s(r, "Id")!, name: s(r, "Name") ?? id }] : [];
  }
  const members = (await client.query<Row>(`SELECT UserOrGroupId FROM GroupMember WHERE GroupId = ${idList([id])} LIMIT 50`)).records.map(r => s(r, "UserOrGroupId")!).filter(x => x?.startsWith("005"));
  if (!members.length) return [];
  return (await client.query<Row>(`SELECT Id, Name FROM User WHERE Id IN (${idList(members)}) AND IsActive = true`)).records.map(r => ({ id: s(r, "Id")!, name: s(r, "Name") ?? "" }));
}

export async function escalateStep(client: SalesforceClient, stepId: string, opts: { reassignTo?: string | null; notify: boolean; note?: string | null }): Promise<EscalationResult> {
  const read = async () => (await client.query<Row>(`SELECT Id, Name, State, StepType, JeopardyStatus, AssignedToId, AssignedTo.Name, OwnerId, Owner.Name, TaskId, FulfillmentPlanId, FulfillmentPlan.Name, FulfillmentPlan.SourceIdentifier FROM FulfillmentStep WHERE Id = ${idList([stepId])} LIMIT 1`)).records[0] ?? null;
  const cur = await read();
  if (!cur) throw Object.assign(new Error("Fulfillment step not found in this org."), { status: 404 });
  if (DONE.test(s(cur, "State") ?? "")) throw new DroInputError(`"${s(cur, "Name")}" is ${s(cur, "State")} — there's nothing to escalate.`);
  if (!opts.reassignTo && !opts.notify) throw new DroInputError("Choose a queue / user to reassign to, notify, or both.");
  const name = (r: Row, rel: string) => ((r[rel] as Row | null)?.Name as string | undefined) ?? null;
  const notes: string[] = [];
  const target = opts.reassignTo ? await resolveTarget(client, opts.reassignTo) : null;
  let taskReassigned = false;

  if (target) {
    if (target.id === s(cur, "AssignedToId")) notes.push(`Already assigned to ${target.name}.`);
    else {
      await client.updateRecord("FulfillmentStep", stepId, { AssignedToId: target.id, OwnerId: target.id });
      const taskId = s(cur, "TaskId");
      if (taskId && target.kind === "user") {
        try { await client.updateRecord("Task", taskId, { OwnerId: target.id }); taskReassigned = true; }
        catch (e) { notes.push(`The step's task wasn't reassigned: ${e instanceof Error ? e.message : String(e)}`); }
      } else if (taskId) notes.push("The step's Salesforce task stays with its owner — tasks can't be owned by a queue.");
    }
  }

  let notified: EscalationResult["notified"] = null;
  if (opts.notify) {
    // Notify-only on an unassigned step (e.g. a failed callout, p15 2026-11-25 order 00000136) → fall back to the step's OWNER, or nobody is told.
    const people = await mentionees(client, target, s(cur, "AssignedToId") ?? s(cur, "OwnerId"));
    const orderId = s((cur.FulfillmentPlan ?? {}) as Row, "SourceIdentifier");
    const order = orderId && /^801/.test(orderId) ? (await client.query<Row>(`SELECT Id, OrderNumber, AccountId FROM Order WHERE Id = ${idList([orderId])} LIMIT 1`).catch(() => ({ records: [] as Row[] }))).records[0] ?? null : null;
    const text = `Fulfillment step "${s(cur, "Name")}" (plan ${name(cur, "FulfillmentPlan") ?? s(cur, "FulfillmentPlanId")}${order ? `, order ${s(order, "OrderNumber")}` : ""}) is ${s(cur, "JeopardyStatus") ? `in jeopardy (${s(cur, "JeopardyStatus")})` : s(cur, "State")}${target ? ` and was reassigned to ${target.name}` : ""}.${opts.note ? ` ${opts.note}` : ""} `;
    const segments: Row[] = [{ type: "Text", text }];
    for (const p of people) segments.push({ type: "Mention", id: p.id }, { type: "Text", text: " " });
    if (!people.length) notes.push("No user to @mention (empty queue) — the post was made without a mention.");
    // Where to post: the order, else its account, else the poster's own feed — the @mention notifies either way. p15 2026-11-25:
    // "Order is not enabled for feeds". Chatter REST is /services/data/vXX/chatter/… (NOT under /connect — that gave 404).
    const subjects: { id: string; label: string }[] = [
      ...(order ? [{ id: s(order, "Id")!, label: "order" }] : []),
      ...(order && s(order, "AccountId") ? [{ id: s(order, "AccountId")!, label: "account" }] : []),
      { id: "me", label: "your feed" },
    ];
    const errors: string[] = [];
    for (const sub of subjects) {
      try {
        const r = await client.request<{ id?: string }>("/chatter/feed-elements", { method: "POST", body: JSON.stringify({ feedElementType: "FeedItem", subjectId: sub.id, body: { messageSegments: segments } }) });
        if (r?.id) { notified = { feedItemId: r.id, postedOn: sub.label, mentioned: people.map(p => p.name) }; break; }
      } catch (e) { errors.push(`${sub.label}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    // The reassignment above already happened — report a failed notification instead of hiding it behind an error.
    if (!notified) notes.push(`Notification not sent — Salesforce refused every Chatter post (${errors.join("; ")}).`);
  }

  const after = await read();
  return {
    step: { id: stepId, name: s(cur, "Name"), state: s(cur, "State"), jeopardyStatus: s(cur, "JeopardyStatus") },
    before: { assignedTo: name(cur, "AssignedTo"), owner: name(cur, "Owner") },
    after: after ? { assignedTo: name(after, "AssignedTo"), owner: name(after, "Owner") } : null,
    taskReassigned, notified, notes,
  };
}
