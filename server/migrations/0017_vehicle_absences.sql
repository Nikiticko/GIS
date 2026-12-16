CREATE TABLE "vehicle_absences" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "vehicle_id" uuid NOT NULL REFERENCES "vehicles"("id") ON DELETE CASCADE,
  "reason" text NOT NULL,
  "start_date" date NOT NULL,
  "end_date" date NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "vehicle_absences_dates_check" CHECK ("end_date" >= "start_date")
);
CREATE INDEX "vehicle_absences_vehicle_dates_idx" ON "vehicle_absences" ("vehicle_id", "start_date", "end_date");
