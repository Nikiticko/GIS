CREATE TABLE "google_drive_accounts" (
  "user_id" uuid PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "email" text NOT NULL,
  "access_token" text NOT NULL,
  "refresh_token" text NOT NULL,
  "access_expires_at" timestamp with time zone NOT NULL,
  "reconnect_required" boolean DEFAULT false NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "google_oauth_states" (
  "state_hash" text PRIMARY KEY NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "verifier" text NOT NULL,
  "return_path" text NOT NULL,
  "telegram" boolean NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "google_oauth_states_user_idx" ON "google_oauth_states" ("user_id");
--> statement-breakpoint
CREATE TABLE "google_drive_imports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "project_id" uuid NOT NULL REFERENCES "production_projects"("id") ON DELETE cascade,
  "request_id" uuid NOT NULL,
  "file_id" text NOT NULL,
  "confidential" boolean NOT NULL,
  "name" text NOT NULL,
  "status" text DEFAULT 'PENDING' NOT NULL,
  "bytes_loaded" bigint DEFAULT 0 NOT NULL,
  "size" bigint,
  "error" text,
  "attachment_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "google_drive_imports_request_file_idx" ON "google_drive_imports" ("user_id", "request_id", "file_id", "confidential");
--> statement-breakpoint
CREATE INDEX "google_drive_imports_project_idx" ON "google_drive_imports" ("project_id", "created_at");
