import { test } from "node:test";
import assert from "node:assert/strict";
import { flowStatusOf } from "./server/design";
import { designChecks } from "./orchestration";

test("p15 CloseCase (SvcCopilotTmpl template, 'active') is packaged — DRO can't run it; an unmanaged flow is active / inactive", () => {
  assert.equal(flowStatusOf([{ ApiName: "CloseCase", IsActive: true, NamespacePrefix: "SvcCopilotTmpl", IsTemplate: true }]), "packaged");
  assert.equal(flowStatusOf([{ ApiName: "Schedule_Delivery_Flow", IsActive: true, NamespacePrefix: null, IsTemplate: false }]), "active");
  assert.equal(flowStatusOf([{ ApiName: "X", IsActive: false, NamespacePrefix: null, IsTemplate: false }]), "inactive");
  assert.equal(flowStatusOf([]), "missing");
  assert.equal(flowStatusOf([{ IsActive: true, NamespacePrefix: "pkg" }, { IsActive: true, NamespacePrefix: null, IsTemplate: false }]), "active", "own flow wins");
});

test("an Auto Task on a packaged flow is a design error", () => {
  const checks = designChecks({ groups: [{ id: "g", name: "G" }], steps: [{ id: "s", name: "U1 Configure Hub", stepType: "AutoTask", groupId: "g", flowDefinitionName: "CloseCase" }], dependencies: [], scenarios: [{ groupId: "g" }], jeopardyStepTypes: [], falloutStepTypes: [], flows: { CloseCase: "packaged" } } as never);
  assert.ok(checks.some(c => c.id === "pkgflow:s" && c.severity === "error"));
});
