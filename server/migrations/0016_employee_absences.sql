CREATE TABLE "employee_absences" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "employee_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "reason" text NOT NULL,
  "start_date" date NOT NULL,
  "end_date" date NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "employee_absences_dates_check" CHECK ("end_date" >= "start_date")
);
CREATE INDEX "employee_absences_employee_dates_idx" ON "employee_absences" ("employee_id", "start_date", "end_date");
