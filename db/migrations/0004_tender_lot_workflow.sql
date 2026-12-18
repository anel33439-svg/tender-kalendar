CREATE TYPE "public"."lot_bid_security_status" AS ENUM('not_started', 'not_required', 'bank_guarantee_in_progress', 'guarantee_issued', 'deposit_transferred');--> statement-breakpoint
CREATE TYPE "public"."lot_decision" AS ENUM('participating', 'declined', 'needs_information');--> statement-breakpoint
CREATE TYPE "public"."lot_decision_maker_role" AS ENUM('director');--> statement-breakpoint
CREATE TYPE "public"."lot_document_status" AS ENUM('not_checked', 'incomplete', 'ready');--> statement-breakpoint
CREATE TYPE "public"."lot_plan_status" AS ENUM('not_generated', 'generated');--> statement-breakpoint
CREATE TYPE "public"."lot_status" AS ENUM('found', 'assessment', 'awaiting_decision', 'participating', 'preparation', 'ready', 'submitted', 'procedure', 'won', 'lost', 'rejected', 'contract_signed', 'declined', 'cancelled', 'archived');--> statement-breakpoint
CREATE TYPE "public"."tender_law" AS ENUM('44_fz', '223_fz');--> statement-breakpoint
CREATE TYPE "public"."tender_platform" AS ENUM('sberbank_ast', 'rts_tender', 'roseltorg');--> statement-breakpoint
CREATE TYPE "public"."tender_procedure" AS ENUM('electronic_auction', 'electronic_request_for_quotations', 'electronic_competition');--> statement-breakpoint
CREATE TYPE "public"."tender_source" AS ENUM('eis', 'manual');--> statement-breakpoint
CREATE TABLE "lot_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"decision" "lot_decision" NOT NULL,
	"decision_maker_role" "lot_decision_maker_role" DEFAULT 'director' NOT NULL,
	"recorded_by_user_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" varchar(1000),
	CONSTRAINT "lot_decisions_decline_reason_check" CHECK ("lot_decisions"."decision" <> 'declined'
    or ("lot_decisions"."reason" is not null and "lot_decisions"."reason" ~ '[^[:space:]]'))
);
--> statement-breakpoint
CREATE TABLE "lot_status_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"from_status" "lot_status" NOT NULL,
	"to_status" "lot_status" NOT NULL,
	"recorded_by_user_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" varchar(1000),
	CONSTRAINT "lot_status_history_outcome_reason_check" CHECK ("lot_status_history"."to_status" not in ('declined', 'rejected')
    or ("lot_status_history"."reason" is not null and "lot_status_history"."reason" ~ '[^[:space:]]'))
);
--> statement-breakpoint
CREATE TABLE "tender_lots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"notice_id" uuid NOT NULL,
	"lot_number" varchar(128),
	"title" varchar(500) NOT NULL,
	"status" "lot_status" DEFAULT 'found' NOT NULL,
	"source_submission_at" timestamp with time zone,
	"source_procedure_at" timestamp with time zone,
	"source_bid_security_at" timestamp with time zone,
	"source_contract_security_at" timestamp with time zone,
	"source_contract_signing_at" timestamp with time zone,
	"manual_submission_at" timestamp with time zone,
	"manual_procedure_at" timestamp with time zone,
	"manual_bid_security_at" timestamp with time zone,
	"manual_contract_security_at" timestamp with time zone,
	"manual_contract_signing_at" timestamp with time zone,
	"plan_status" "lot_plan_status" DEFAULT 'not_generated' NOT NULL,
	"document_readiness" "lot_document_status" DEFAULT 'not_checked' NOT NULL,
	"bid_security_status" "lot_bid_security_status" DEFAULT 'not_started' NOT NULL,
	CONSTRAINT "tender_lots_organization_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "tender_lots_notice_lot_number_uq" UNIQUE("organization_id","notice_id","lot_number")
);
--> statement-breakpoint
CREATE TABLE "tender_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"source" "tender_source" NOT NULL,
	"source_reference" varchar(128),
	"source_url" varchar(2048),
	"title" varchar(500) NOT NULL,
	"customer_name" varchar(500),
	"law" "tender_law" NOT NULL,
	"procedure" "tender_procedure" NOT NULL,
	"platform" "tender_platform",
	"platform_url" varchar(2048),
	CONSTRAINT "tender_notices_organization_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "tender_notices_source_reference_uq" UNIQUE("organization_id","source","source_reference"),
	CONSTRAINT "tender_notices_eis_reference_check" CHECK ("tender_notices"."source" <> 'eis'
    or ("tender_notices"."source_reference" is not null and "tender_notices"."source_reference" ~ '[^[:space:]]'))
);
--> statement-breakpoint
ALTER TABLE "lot_decisions" ADD CONSTRAINT "lot_decisions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_decisions" ADD CONSTRAINT "lot_decisions_organization_lot_fk" FOREIGN KEY ("organization_id","lot_id") REFERENCES "public"."tender_lots"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_status_history" ADD CONSTRAINT "lot_status_history_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_status_history" ADD CONSTRAINT "lot_status_history_organization_lot_fk" FOREIGN KEY ("organization_id","lot_id") REFERENCES "public"."tender_lots"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tender_lots" ADD CONSTRAINT "tender_lots_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tender_lots" ADD CONSTRAINT "tender_lots_organization_notice_fk" FOREIGN KEY ("organization_id","notice_id") REFERENCES "public"."tender_notices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tender_notices" ADD CONSTRAINT "tender_notices_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lot_decisions_organization_lot_idx" ON "lot_decisions" USING btree ("organization_id","lot_id");--> statement-breakpoint
CREATE INDEX "lot_status_history_organization_lot_idx" ON "lot_status_history" USING btree ("organization_id","lot_id");