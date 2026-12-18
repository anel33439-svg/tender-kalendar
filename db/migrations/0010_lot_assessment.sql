CREATE TYPE "public"."lot_assessment_executor_role" AS ENUM('engineer', 'specialist');--> statement-breakpoint
CREATE TYPE "public"."lot_security_method" AS ENUM('deposit', 'guarantee', 'not_required');--> statement-breakpoint
CREATE TYPE "public"."lot_technical_feasibility" AS ENUM('feasible', 'conditional', 'not_feasible');--> statement-breakpoint
CREATE TABLE "lot_assessments" (
	"organization_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"technical_feasibility" "lot_technical_feasibility",
	"executor_role" "lot_assessment_executor_role" NOT NULL,
	"documentation_reviewed" boolean DEFAULT false NOT NULL,
	"initial_price_minor" bigint,
	"estimated_cost_minor" bigint,
	"estimated_margin_bps" integer,
	"bid_security_amount_minor" bigint,
	"bid_security_method" "lot_security_method",
	"key_risks" varchar(1000),
	CONSTRAINT "lot_assessments_organization_id_lot_id_pk" PRIMARY KEY("organization_id","lot_id"),
	CONSTRAINT "lot_assessment_price_bounds" CHECK ("lot_assessments"."initial_price_minor" between 0 and 100000000000000),
	CONSTRAINT "lot_assessment_cost_bounds" CHECK ("lot_assessments"."estimated_cost_minor" between 0 and 100000000000000),
	CONSTRAINT "lot_assessment_security_bounds" CHECK ("lot_assessments"."bid_security_amount_minor" between 0 and 100000000000000),
	CONSTRAINT "lot_assessment_margin_bounds" CHECK ("lot_assessments"."estimated_margin_bps" between -100000 and 10000)
);
--> statement-breakpoint
ALTER TABLE "lot_assessments" ADD CONSTRAINT "lot_assessments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_assessments" ADD CONSTRAINT "lot_assessments_organization_lot_fk" FOREIGN KEY ("organization_id","lot_id") REFERENCES "public"."tender_lots"("organization_id","id") ON DELETE no action ON UPDATE no action;