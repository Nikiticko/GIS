import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const users = pgTable("users", {
  id: id(), name: text("name").notNull(), role: text("role").notNull(), phone: text("phone"),
  active: boolean("active").notNull().default(true), foreman: boolean("foreman").notNull().default(false),
  confidentialAccess: boolean("confidential_access").notNull().default(false),
  keyCode: text("key_code").notNull().unique(), createdAt: createdAt(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [check("users_role_check", sql`${t.role} in ('ADMIN', 'MANAGER', 'PRODUCTION_HEAD', 'PRODUCTION_EMPLOYEE')`),
  check("users_code_check", sql`${t.keyCode} ~ '^[0-9]{6}$'`),
  check("users_foreman_check", sql`not ${t.foreman} or ${t.role} = 'PRODUCTION_EMPLOYEE'`),
  uniqueIndex("one_admin").on(t.role).where(sql`${t.role} = 'ADMIN'`)]);
export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), userId: uuid("user_id").notNull().references(() => users.id), createdAt: createdAt(),
}, (t) => [index("sessions_user_idx").on(t.userId)]);
export const googleDriveAccounts = pgTable("google_drive_accounts", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  email: text("email").notNull(), accessToken: text("access_token").notNull(), refreshToken: text("refresh_token").notNull(),
  accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }).notNull(),
  reconnectRequired: boolean("reconnect_required").notNull().default(false), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
export const googleOAuthStates = pgTable("google_oauth_states", {
  stateHash: text("state_hash").primaryKey(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  verifier: text("verifier").notNull(), returnPath: text("return_path").notNull(), telegram: boolean("telegram").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(), usedAt: timestamp("used_at", { withTimezone: true }), createdAt: createdAt(),
}, (t) => [index("google_oauth_states_user_idx").on(t.userId)]);
export const googleDriveImports = pgTable("google_drive_imports", {
  id: id(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  requestId: uuid("request_id").notNull(), fileId: text("file_id").notNull(), confidential: boolean("confidential").notNull(),
  name: text("name").notNull(), status: text("status").notNull().default("PENDING"),
  bytesLoaded: bigint("bytes_loaded", { mode: "number" }).notNull().default(0), size: bigint("size", { mode: "number" }),
  error: text("error"), attachmentId: uuid("attachment_id"), createdAt: createdAt(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("google_drive_imports_request_file_idx").on(t.userId, t.requestId, t.fileId, t.confidential), index("google_drive_imports_project_idx").on(t.projectId, t.createdAt)]);
export const loginAttempts = pgTable("login_attempts", {
  id: text("id").primaryKey(), startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(), count: integer("count").notNull(),
});
export const workTypes = pgTable("work_types", { id: id(), name: text("name").notNull(), active: boolean("active").notNull().default(true) });
export const vehicles = pgTable("vehicles", { id: id(), name: text("name").notNull(), registration: text("registration").notNull(), active: boolean("active").notNull().default(true) });
export const projects = pgTable("production_projects", {
  id: id(), name: text("name").notNull(), managerId: uuid("manager_id").notNull().references(() => users.id),
  creatorId: uuid("creator_id").notNull().references(() => users.id), workTypeId: uuid("work_type_id").notNull().references(() => workTypes.id),
  address: text("address"), locationUrl: text("gps"), volume: text("volume"), information: text("information"),
  desiredStart: date("desired_start"), desiredEnd: date("desired_end"), plannedStart: date("planned_start"), plannedEnd: date("planned_end"),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  archivedAt: timestamp("archived_at", { withTimezone: true }), createdAt: createdAt(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [check("project_location_check", sql`coalesce(length(trim(${t.address})), 0) > 0`),
  check("project_desired_dates_check", sql`(${t.desiredStart} is null and ${t.desiredEnd} is null) or (${t.desiredStart} is not null and ${t.desiredEnd} is not null and ${t.desiredEnd} >= ${t.desiredStart})`),
  check("project_planned_dates_check", sql`(${t.plannedStart} is null and ${t.plannedEnd} is null) or (${t.plannedStart} is not null and ${t.plannedEnd} is not null and ${t.plannedEnd} >= ${t.plannedStart})`),
  index("production_projects_manager_idx").on(t.managerId)]);
export const assignments = pgTable("production_assignments", {
  id: id(), projectId: uuid("project_id").notNull().references(() => projects.id), userId: uuid("user_id").notNull().references(() => users.id), responsible: boolean("responsible").notNull().default(false),
  notifiedAt: timestamp("notified_at", { withTimezone: true }),
}, (t) => [uniqueIndex("assignment_project_user_idx").on(t.projectId, t.userId), uniqueIndex("assignment_responsible_idx").on(t.projectId).where(sql`${t.responsible}`), index("assignment_user_idx").on(t.userId)]);
export const employeeAbsences = pgTable("employee_absences", {
  id: id(), employeeId: uuid("employee_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(), start: date("start_date").notNull(), end: date("end_date").notNull(), createdAt: createdAt(),
}, (t) => [check("employee_absences_dates_check", sql`${t.end} >= ${t.start}`), index("employee_absences_employee_dates_idx").on(t.employeeId, t.start, t.end)]);
export const vehicleAbsences = pgTable("vehicle_absences", {
  id: id(), vehicleId: uuid("vehicle_id").notNull().references(() => vehicles.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(), start: date("start_date").notNull(), end: date("end_date").notNull(), createdAt: createdAt(),
}, (t) => [check("vehicle_absences_dates_check", sql`${t.end} >= ${t.start}`), index("vehicle_absences_vehicle_dates_idx").on(t.vehicleId, t.start, t.end)]);
export const projectVehicles = pgTable("production_project_vehicles", {
  projectId: uuid("project_id").notNull().references(() => projects.id), vehicleId: uuid("vehicle_id").notNull().references(() => vehicles.id),
}, (t) => [uniqueIndex("project_vehicle_idx").on(t.projectId, t.vehicleId), index("project_vehicle_vehicle_idx").on(t.vehicleId)]);
export const attachments = pgTable("attachments", {
  id: id(), projectId: uuid("project_id").notNull().references(() => projects.id), uploaderId: uuid("uploader_id").notNull().references(() => users.id),
  name: text("name").notNull(), storageKey: text("storage_key").notNull().unique(), contentType: text("content_type").notNull(), size: bigint("size", { mode: "number" }).notNull(), createdAt: createdAt(), deletedAt: timestamp("deleted_at", { withTimezone: true }), storageDeletedAt: timestamp("storage_deleted_at", { withTimezone: true }),
}, (t) => [index("attachments_project_idx").on(t.projectId), index("attachments_active_project_created_idx").on(t.projectId, t.createdAt).where(sql`${t.deletedAt} is null`), index("attachments_cleanup_idx").on(t.id).where(sql`${t.deletedAt} is not null and ${t.storageDeletedAt} is null`)]);
export const projectConfidential = pgTable("project_confidential", {
  projectId: uuid("project_id").primaryKey().references(() => projects.id),
  cost: numeric("cost", { precision: 14, scale: 2 }), comment: text("comment"),
  createdAt: createdAt(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
export const confidentialAttachments = pgTable("confidential_attachments", {
  id: id(), projectId: uuid("project_id").notNull().references(() => projectConfidential.projectId), uploaderId: uuid("uploader_id").notNull().references(() => users.id),
  name: text("name").notNull(), storageKey: text("storage_key").notNull().unique(), contentType: text("content_type").notNull(), size: bigint("size", { mode: "number" }).notNull(), createdAt: createdAt(), deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (t) => [index("confidential_attachments_project_idx").on(t.projectId), index("confidential_attachments_active_project_idx").on(t.projectId, t.createdAt).where(sql`${t.deletedAt} is null`)]);
export const storageDeletionJobs = pgTable("storage_deletion_jobs", {
  storageKey: text("storage_key").primaryKey(), attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(), lastError: text("last_error"), createdAt: createdAt(),
}, (t) => [index("storage_deletion_jobs_pending_idx").on(t.nextAttemptAt)]);
export const notifications = pgTable("notifications", {
  id: id(), userId: uuid("user_id").notNull().references(() => users.id), type: text("type").notNull(), projectId: uuid("project_id").references(() => projects.id), subjectUserId: uuid("subject_user_id").references(() => users.id), payload: jsonb("payload").$type<NotificationPayload>(), createdAt: createdAt(), readAt: timestamp("read_at", { withTimezone: true }),
  eventKey: text("event_key").unique(),
}, (t) => [index("notifications_user_idx").on(t.userId, t.createdAt)]);
export type NotificationPayload = { projectName: string; manager?: string; address?: string | null; locationUrl?: string | null; start?: string | null; end?: string | null; workType?: string; volume?: string | null; information?: string | null; responsible?: string | null; team?: string[]; vehicles?: string[]; changes?: { field: string; before: string | null; after: string | null }[] };
export const notificationBatches = pgTable("notification_batches", {
  id: id(), userId: uuid("user_id").notNull().references(() => users.id), projectId: uuid("project_id").notNull().references(() => projects.id),
  actorId: uuid("actor_id").notNull().references(() => users.id), payload: jsonb("payload").$type<NotificationPayload>().notNull(),
  firstChangedAt: timestamp("first_changed_at", { withTimezone: true }).notNull().defaultNow(), lastChangedAt: timestamp("last_changed_at", { withTimezone: true }).notNull().defaultNow(),
  sendAt: timestamp("send_at", { withTimezone: true }).notNull(),
}, (t) => [uniqueIndex("notification_batches_project_user_idx").on(t.projectId, t.userId), index("notification_batches_send_idx").on(t.sendAt)]);
export const telegramLinks = pgTable("telegram_links", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  telegramUserId: bigint("telegram_user_id", { mode: "number" }).notNull().unique(),
  chatId: bigint("chat_id", { mode: "number" }).notNull(),
  username: text("username"),
  createdAt: createdAt(),
});
export const telegramLinkTokens = pgTable("telegram_link_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index("telegram_link_tokens_user_idx").on(t.userId)]);
export const browserAuthTokens = pgTable("browser_auth_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index("browser_auth_tokens_user_idx").on(t.userId)]);
export const telegramDeliveries = pgTable("telegram_deliveries", {
  notificationId: uuid("notification_id").primaryKey().references(() => notifications.id, { onDelete: "cascade" }),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  failedAt: timestamp("failed_at", { withTimezone: true }),
  lastError: text("last_error"),
}, (t) => [index("telegram_deliveries_pending_idx").on(t.nextAttemptAt).where(sql`${t.sentAt} is null and ${t.failedAt} is null`)]);
export const telegramAttachmentDeliveries = pgTable("telegram_attachment_deliveries", {
  notificationId: uuid("notification_id").notNull().references(() => notifications.id, { onDelete: "cascade" }),
  attachmentId: uuid("attachment_id").notNull().references(() => attachments.id, { onDelete: "cascade" }),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  failedAt: timestamp("failed_at", { withTimezone: true }),
  lastError: text("last_error"),
}, (t) => [primaryKey({ columns: [t.notificationId, t.attachmentId] }), index("telegram_attachment_deliveries_pending_idx").on(t.nextAttemptAt).where(sql`${t.sentAt} is null and ${t.failedAt} is null`)]);
export const audit = pgTable("audit", {
  id: id(), actorId: uuid("actor_id").notNull().references(() => users.id), entityType: text("entity_type").notNull(), entityId: uuid("entity_id").notNull(), action: text("action").notNull(), field: text("field"), oldValue: text("old_value"), newValue: text("new_value"), createdAt: createdAt(),
}, (t) => [index("audit_entity_idx").on(t.entityType, t.entityId), index("audit_created_idx").on(t.createdAt)]);
