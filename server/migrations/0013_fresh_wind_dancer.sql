CREATE TABLE "confidential_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"uploader_id" uuid NOT NULL,
	"name" text NOT NULL,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"size" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "confidential_attachments_storage_key_unique" UNIQUE("storage_key")
);
--> statement-breakpoint
CREATE TABLE "project_confidential" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"cost" numeric(14, 2),
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "confidential_access" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "confidential_attachments" ADD CONSTRAINT "confidential_attachments_project_id_project_confidential_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project_confidential"("project_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidential_attachments" ADD CONSTRAINT "confidential_attachments_uploader_id_users_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_confidential" ADD CONSTRAINT "project_confidential_project_id_production_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."production_projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "confidential_attachments_project_idx" ON "confidential_attachments" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "confidential_attachments_active_project_idx" ON "confidential_attachments" USING btree ("project_id","created_at") WHERE "confidential_attachments"."deleted_at" is null;