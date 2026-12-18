CREATE TYPE "public"."task_duration_basis" AS ENUM('work', 'anchor_offset');--> statement-breakpoint
ALTER TYPE "public"."lot_task_schedule_state" ADD VALUE 'satisfied_by_dossier';--> statement-breakpoint
ALTER TABLE "lot_tasks" ADD COLUMN "duration_basis" "task_duration_basis" DEFAULT 'work' NOT NULL;