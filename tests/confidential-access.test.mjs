import assert from "node:assert/strict";
import test from "node:test";
import { confidentialAccess } from "../server/confidential-access.ts";

const project = { creatorId: "manager-1", archivedAt: null };

test("manager creator can view and edit without an explicit permission", () => {
  assert.deepEqual(confidentialAccess({ id: "manager-1", role: "MANAGER", confidentialAccess: false }, project, true), { canView: true, canEdit: true });
});

test("explicit permission grants read-only access", () => {
  assert.deepEqual(confidentialAccess({ id: "head-1", role: "PRODUCTION_HEAD", confidentialAccess: true }, project, true), { canView: true, canEdit: false });
});

test("permission never expands project visibility", () => {
  assert.deepEqual(confidentialAccess({ id: "employee-1", role: "PRODUCTION_EMPLOYEE", confidentialAccess: true }, project, false), { canView: false, canEdit: false });
});

test("revoked permission removes access immediately", () => {
  assert.deepEqual(confidentialAccess({ id: "head-1", role: "PRODUCTION_HEAD", confidentialAccess: false }, project, true), { canView: false, canEdit: false });
});

test("archived projects remain visible but read-only for their manager creator", () => {
  assert.deepEqual(confidentialAccess({ id: "manager-1", role: "MANAGER", confidentialAccess: false }, { ...project, archivedAt: "2026-12-10T00:00:00Z" }, true), { canView: true, canEdit: false });
});
