CREATE TYPE "public"."lot_task_anchor" AS ENUM('submission', 'bid_security', 'procedure', 'contract_security', 'contract_signing');--> statement-breakpoint
CREATE TYPE "public"."task_duration_unit" AS ENUM('business_days', 'calendar_days', 'hours');--> statement-breakpoint
CREATE TYPE "public"."external_executor_role" AS ENUM('specialist', 'director', 'engineer', 'accountant');--> statement-breakpoint
CREATE TYPE "public"."lot_task_phase" AS ENUM('preliminary', 'participation');--> statement-breakpoint
CREATE TYPE "public"."lot_task_schedule_state" AS ENUM('normal', 'due', 'critical_insufficient_time', 'awaiting_date', 'unconfigured');--> statement-breakpoint
CREATE TYPE "public"."lot_task_status" AS ENUM('not_started', 'in_progress', 'in_review', 'done', 'needs_correction', 'not_participating');--> statement-breakpoint
CREATE TYPE "public"."dossier_document_type" AS ENUM('registry_extract', 'tax_clearance', 'charter_documents', 'director_appointment', 'power_of_attorney', 'licenses_sro', 'financial_statements', 'wage_clearance');--> statement-breakpoint
CREATE TYPE "public"."lot_checklist_document_status" AS ENUM('not_started', 'in_progress', 'in_review', 'ready', 'needs_correction', 'not_applicable');--> statement-breakpoint
CREATE TYPE "public"."lot_document_kind" AS ENUM('lot', 'dossier', 'special');--> statement-breakpoint
CREATE TYPE "public"."lot_document_stage" AS ENUM('submission', 'contract');--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'readiness.override';--> statement-breakpoint
ALTER TYPE "public"."audit_object_type" ADD VALUE 'readiness_override';--> statement-breakpoint
CREATE TABLE "lot_participation_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"checklist_confirmed_at" timestamp with time zone,
	CONSTRAINT "lot_participation_plans_organization_lot_uq" UNIQUE("organization_id","lot_id")
);
--> statement-breakpoint
CREATE TABLE "lot_task_dependencies" (
	"organization_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"prerequisite_id" uuid NOT NULL,
	CONSTRAINT "lot_task_dependencies_edge_uq" UNIQUE("organization_id","lot_id","task_id","prerequisite_id"),
	CONSTRAINT "lot_task_dependencies_no_self_check" CHECK ("lot_task_dependencies"."task_id" <> "lot_task_dependencies"."prerequisite_id")
);
--> statement-breakpoint
CREATE TABLE "lot_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"key" varchar(64) NOT NULL,
	"title" varchar(250) NOT NULL,
	"phase" "lot_task_phase" NOT NULL,
	"anchor" "lot_task_anchor" NOT NULL,
	"official_deadline_at" timestamp with time zone,
	"internal_deadline_at" timestamp with time zone,
	"manual_deadline_at" timestamp with time zone,
	"planned_start_at" timestamp with time zone,
	"duration_unit" "task_duration_unit",
	"duration_amount" integer,
	"schedule_state" "lot_task_schedule_state" NOT NULL,
	"executor_role" "external_executor_role",
	"executor_label" varchar(120),
	"status" "lot_task_status" DEFAULT 'not_started' NOT NULL,
	"external_url" varchar(2048),
	"comment" varchar(1000),
	CONSTRAINT "lot_tasks_organization_lot_id_uq" UNIQUE("organization_id","lot_id","id"),
	CONSTRAINT "lot_tasks_organization_lot_phase_key_uq" UNIQUE("organization_id","lot_id","phase","key"),
	CONSTRAINT "lot_tasks_duration_check" CHECK (("lot_tasks"."duration_unit" is null and "lot_tasks"."duration_amount" is null)
    or ("lot_tasks"."duration_unit" is not null and "lot_tasks"."duration_amount" is not null
      and "lot_tasks"."duration_amount" between 0 and (case when "lot_tasks"."duration_unit" = 'hours' then 8784 else 366 end)))
);
--> statement-breakpoint
CREATE TABLE "procedure_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"procedure" "tender_procedure" NOT NULL,
	"documents" jsonb NOT NULL,
	"tasks" jsonb NOT NULL,
	CONSTRAINT "procedure_templates_organization_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "procedure_templates_organization_procedure_uq" UNIQUE("organization_id","procedure")
);
--> statement-breakpoint
CREATE TABLE "dossier_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"type" "dossier_document_type" NOT NULL,
	"title" varchar(250) NOT NULL,
	"external_url" varchar(2048),
	"version" varchar(100),
	"issued_on" date,
	"expires_on" date,
	"expires_at" timestamp with time zone,
	"max_age_days" integer,
	"owner_role" "external_executor_role",
	"comment" varchar(1000),
	CONSTRAINT "dossier_documents_organization_type_id_uq" UNIQUE("organization_id","type","id"),
	CONSTRAINT "dossier_documents_date_order_check" CHECK ("dossier_documents"."expires_on" >= "dossier_documents"."issued_on"),
	CONSTRAINT "dossier_documents_age_check" CHECK ("dossier_documents"."max_age_days" between 0 and 3660)
);
--> statement-breakpoint
CREATE TABLE "lot_readiness_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"calculated_readiness" varchar(12) DEFAULT 'incomplete' NOT NULL,
	"reason" varchar(1000) NOT NULL,
	"recorded_by_user_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lot_readiness_overrides_reason_check" CHECK ("lot_readiness_overrides"."reason" ~ '[^[:space:]]'),
	CONSTRAINT "lot_readiness_overrides_calculated_check" CHECK ("lot_readiness_overrides"."calculated_readiness" = 'incomplete')
);
--> statement-breakpoint
CREATE TABLE "lot_required_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"key" varchar(64) NOT NULL,
	"kind" "lot_document_kind" NOT NULL,
	"dossier_type" "dossier_document_type",
	"dossier_document_id" uuid,
	"title" varchar(250) NOT NULL,
	"stage" "lot_document_stage" NOT NULL,
	"required" boolean NOT NULL,
	"max_age_days" integer,
	"status" "lot_checklist_document_status" DEFAULT 'not_started' NOT NULL,
	"external_url" varchar(2048),
	"comment" varchar(1000),
	CONSTRAINT "lot_required_documents_organization_lot_key_uq" UNIQUE("organization_id","lot_id","key"),
	CONSTRAINT "lot_required_documents_dossier_type_check" CHECK (("lot_required_documents"."kind" = 'dossier') = ("lot_required_documents"."dossier_type" is not null)
    and ("lot_required_documents"."kind" = 'dossier' or "lot_required_documents"."dossier_document_id" is null)),
	CONSTRAINT "lot_required_documents_age_check" CHECK ("lot_required_documents"."max_age_days" between 0 and 3660),
	CONSTRAINT "lot_required_documents_exemption_check" CHECK ("lot_required_documents"."status" <> 'not_applicable'
    or ("lot_required_documents"."comment" is not null and "lot_required_documents"."comment" ~ '[^[:space:]]'))
);
--> statement-breakpoint
ALTER TABLE "lot_participation_plans" ADD CONSTRAINT "lot_participation_plans_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_participation_plans" ADD CONSTRAINT "lot_participation_plans_organization_lot_fk" FOREIGN KEY ("organization_id","lot_id") REFERENCES "public"."tender_lots"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_participation_plans" ADD CONSTRAINT "lot_participation_plans_organization_template_fk" FOREIGN KEY ("organization_id","template_id") REFERENCES "public"."procedure_templates"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_task_dependencies" ADD CONSTRAINT "lot_task_dependencies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_task_dependencies" ADD CONSTRAINT "lot_task_dependencies_organization_task_fk" FOREIGN KEY ("organization_id","lot_id","task_id") REFERENCES "public"."lot_tasks"("organization_id","lot_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_task_dependencies" ADD CONSTRAINT "lot_task_dependencies_organization_prerequisite_fk" FOREIGN KEY ("organization_id","lot_id","prerequisite_id") REFERENCES "public"."lot_tasks"("organization_id","lot_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_tasks" ADD CONSTRAINT "lot_tasks_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_tasks" ADD CONSTRAINT "lot_tasks_organization_lot_fk" FOREIGN KEY ("organization_id","lot_id") REFERENCES "public"."tender_lots"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "procedure_templates" ADD CONSTRAINT "procedure_templates_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dossier_documents" ADD CONSTRAINT "dossier_documents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_readiness_overrides" ADD CONSTRAINT "lot_readiness_overrides_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_readiness_overrides" ADD CONSTRAINT "lot_readiness_overrides_organization_lot_fk" FOREIGN KEY ("organization_id","lot_id") REFERENCES "public"."tender_lots"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_required_documents" ADD CONSTRAINT "lot_required_documents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_required_documents" ADD CONSTRAINT "lot_required_documents_organization_plan_fk" FOREIGN KEY ("organization_id","lot_id") REFERENCES "public"."lot_participation_plans"("organization_id","lot_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_required_documents" ADD CONSTRAINT "lot_required_documents_organization_dossier_fk" FOREIGN KEY ("organization_id","dossier_type","dossier_document_id") REFERENCES "public"."dossier_documents"("organization_id","type","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lot_readiness_overrides_organization_lot_idx" ON "lot_readiness_overrides" USING btree ("organization_id","lot_id");