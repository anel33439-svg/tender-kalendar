CREATE TYPE "public"."task_duration_basis" AS ENUM('work', 'anchor_offset');--> statement-breakpoint
ALTER TYPE "public"."lot_task_schedule_state" ADD VALUE 'satisfied_by_dossier';--> statement-breakpoint
ALTER TABLE "lot_tasks" ADD COLUMN "duration_basis" "task_duration_basis" DEFAULT 'work' NOT NULL;--> statement-breakpoint
-- Match the original reminder key, anchor and duration. Customized timing and
-- all manual task fields retain their values. Tax acquisition is actual work.
WITH legacy_reminders(key, anchor, unit, amount) AS (
	VALUES
		('technical_proposal', 'submission', 'business_days', 7),
		('technical_proposal_check', 'submission', 'calendar_days', 3),
		('price_proposal', 'submission', 'calendar_days', 2),
		('price_proposal_check', 'submission', 'hours', 24),
		('bid_security', 'bid_security', 'business_days', 5),
		('director_signature', 'submission', 'business_days', 5)
),
updated_rules AS (
	SELECT templates.id, jsonb_agg(
		CASE WHEN reminder.key IS NULL THEN entry.rule
			ELSE entry.rule || '{"durationBasis":"anchor_offset"}'::jsonb END
		ORDER BY entry.position
	) AS tasks
	FROM "procedure_templates" AS templates
	CROSS JOIN LATERAL jsonb_array_elements(templates.tasks) WITH ORDINALITY AS entry(rule, position)
	LEFT JOIN legacy_reminders AS reminder
		ON entry.rule->>'key' = reminder.key
		AND entry.rule->>'anchor' = reminder.anchor
		AND entry.rule->'duration' = jsonb_build_object('unit', reminder.unit, 'amount', reminder.amount)
		AND NOT (entry.rule ? 'durationBasis')
	GROUP BY templates.id
	HAVING bool_or(reminder.key IS NOT NULL)
),
updated_templates AS (
	UPDATE "procedure_templates" AS templates
	SET tasks = updated_rules.tasks
	FROM updated_rules
	WHERE templates.id = updated_rules.id
)
UPDATE "lot_tasks" AS task
SET duration_basis = 'anchor_offset'
FROM legacy_reminders AS reminder
WHERE task.key = reminder.key
	AND task.anchor::text = reminder.anchor
	AND task.duration_unit::text = reminder.unit
	AND task.duration_amount = reminder.amount;
