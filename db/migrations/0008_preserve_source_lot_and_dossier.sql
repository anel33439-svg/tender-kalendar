ALTER TABLE "tender_lots" DROP CONSTRAINT "tender_lots_notice_lot_number_uq";--> statement-breakpoint
ALTER TABLE "tender_lots" ADD COLUMN "source_listed" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "lot_participation_plans" ADD COLUMN "task_rules" jsonb;--> statement-breakpoint
UPDATE "tender_lots" AS lot
SET "source_listed" = false
FROM "eis_source_checks" AS checks
JOIN "source_snapshots" AS snapshot
  ON snapshot."organization_id" = checks."organization_id"
  AND snapshot."notice_id" = checks."notice_id"
  AND snapshot."id" = checks."current_snapshot_id"
WHERE lot."organization_id" = checks."organization_id" AND lot."notice_id" = checks."notice_id"
  AND lot."source_lot_id" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(snapshot."payload" #> '{notice,lots}') AS item
    WHERE item ->> 'sourceLotId' = lot."source_lot_id"
  );--> statement-breakpoint
UPDATE "lot_participation_plans" AS plan
SET "task_rules" = template."tasks"
FROM "procedure_templates" AS template
WHERE plan."organization_id" = template."organization_id" AND plan."template_id" = template."id";--> statement-breakpoint
CREATE UNIQUE INDEX "tender_lots_notice_listed_lot_number_uq" ON "tender_lots" USING btree ("organization_id","notice_id","lot_number") WHERE "tender_lots"."source_listed" = true;
