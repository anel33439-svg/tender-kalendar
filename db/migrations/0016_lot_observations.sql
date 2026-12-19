CREATE TYPE "public"."observation_kind" AS ENUM('ready_interval', 'returned', 'bid_security', 'contract_security');--> statement-breakpoint
CREATE TABLE "lot_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"kind" "observation_kind" NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"incomplete_package" boolean,
	"reason" varchar(1000)
);
--> statement-breakpoint
ALTER TABLE "lot_status_history" ADD COLUMN "incomplete_package" boolean;--> statement-breakpoint
ALTER TABLE "lot_observations" ADD CONSTRAINT "lot_observations_lot_fk" FOREIGN KEY ("organization_id","lot_id") REFERENCES "public"."tender_lots"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lot_observations_lot_idx" ON "lot_observations" USING btree ("organization_id","lot_id");