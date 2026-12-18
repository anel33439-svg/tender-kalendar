ALTER TABLE "source_snapshots" ALTER COLUMN "content_hash" DROP NOT NULL;--> statement-breakpoint
-- Only ASCII letters and digits can survive the public query allowlist.
-- Decode those bytes after splitting pairs, keeping encoded separators inert.
CREATE FUNCTION pg_temp.eis_public_query_component(component text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT AS $cleanup$
  SELECT coalesce(string_agg(
    CASE WHEN octet BETWEEN 48 AND 57 OR octet BETWEEN 65 AND 90 OR octet BETWEEN 97 AND 122
      THEN chr(octet) ELSE token END,
    '' ORDER BY ordinal
  ), '')
  FROM (
    SELECT matched[1] AS token, ordinal,
      CASE WHEN matched[1] ~ '^%[0-9a-fA-F]{2}$' THEN get_byte(decode(substr(matched[1], 2), 'hex'), 0) END AS octet
    FROM regexp_matches(component, '%[0-9a-fA-F]{2}|.', 'g') WITH ORDINALITY AS entries(matched, ordinal)
  ) AS tokens
$cleanup$;--> statement-breakpoint
CREATE FUNCTION pg_temp.eis_public_link(link text, allow_base boolean) RETURNS text
LANGUAGE sql IMMUTABLE STRICT AS $cleanup$
  WITH parts AS (
    SELECT regexp_replace(link, '[?#].*$', '') AS base,
      substring(split_part(link, '#', 1) FROM '^[^?]*[?](.*)$') AS query
  ), decoded AS (
    SELECT pg_temp.eis_public_query_component(split_part(value, '=', 1)) AS name,
      pg_temp.eis_public_query_component(coalesce(substring(value FROM '^[^=]*=(.*)$'), '')) AS parameter
    FROM parts CROSS JOIN LATERAL unnest(string_to_array(parts.query, '&')) AS entry(value)
    WHERE value <> ''
  ), parameters AS (
    SELECT string_agg(name || '=' || parameter, '&' ORDER BY name COLLATE "C") AS normalized,
      count(*) AS pair_count, count(*) = count(DISTINCT name) AND
      bool_and(name IN ('regNumber', 'purchaseNumber', 'noticeNumber', 'lotNumber', 'id')
        AND parameter ~ '^[0-9]{1,32}$') AS is_public
    FROM decoded
  )
  SELECT CASE
    WHEN base !~ '^https://[^/?#@]+' OR base ~ '^https://[^/?#]*@' THEN NULL
    WHEN strpos(link, '#') > 0 AND NOT allow_base THEN NULL
    WHEN pair_count = 0 THEN base
    WHEN is_public THEN base || '?' || normalized
    WHEN allow_base THEN base
    ELSE NULL
  END
  FROM parts CROSS JOIN parameters
$cleanup$;--> statement-breakpoint
CREATE FUNCTION pg_temp.eis_public_links(links jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT AS $cleanup$
  SELECT coalesce(jsonb_agg(link ORDER BY link COLLATE "C"), '[]'::jsonb)
  FROM (
    SELECT DISTINCT pg_temp.eis_public_link(value, false) AS link
    FROM jsonb_array_elements_text(links)
  ) AS cleaned
  WHERE link IS NOT NULL
$cleanup$;--> statement-breakpoint
WITH cleaned_snapshots AS (
  SELECT snapshot."id", snapshot."payload" || jsonb_build_object(
    'notice', snapshot."payload" -> 'notice' || jsonb_build_object(
      'sourceUrl', pg_temp.eis_public_link(snapshot."payload" #>> '{notice,sourceUrl}', true),
      'platformUrl', pg_temp.eis_public_link(snapshot."payload" #>> '{notice,platformUrl}', true),
      'documentLinks', pg_temp.eis_public_links(snapshot."payload" #> '{notice,documentLinks}'),
      'lots', (
        SELECT jsonb_agg(lot || jsonb_build_object('documentLinks', pg_temp.eis_public_links(lot -> 'documentLinks'))
          ORDER BY ordinal)
        FROM jsonb_array_elements(snapshot."payload" #> '{notice,lots}') WITH ORDINALITY AS entries(lot, ordinal)
      )
    )
  ) AS payload
  FROM "source_snapshots" AS snapshot
)
UPDATE "source_snapshots" AS snapshot
SET "payload" = cleaned.payload, "content_hash" = NULL
FROM cleaned_snapshots AS cleaned
WHERE snapshot."id" = cleaned."id" AND snapshot."payload" IS DISTINCT FROM cleaned.payload;--> statement-breakpoint
UPDATE "source_changes"
SET "old_value" = pg_temp.eis_public_links("old_value"), "new_value" = pg_temp.eis_public_links("new_value")
WHERE "field" = 'documentLinks';--> statement-breakpoint
UPDATE "source_changes"
SET "old_value" = to_jsonb(pg_temp.eis_public_link("old_value" #>> '{}', true)),
    "new_value" = to_jsonb(pg_temp.eis_public_link("new_value" #>> '{}', true))
WHERE "field" IN ('sourceUrl', 'platformUrl');--> statement-breakpoint
UPDATE "tender_notices"
SET "source_url" = pg_temp.eis_public_link("source_url", true),
    "platform_url" = pg_temp.eis_public_link("platform_url", true)
WHERE "source" = 'eis';--> statement-breakpoint
DROP FUNCTION pg_temp.eis_public_links(jsonb);--> statement-breakpoint
DROP FUNCTION pg_temp.eis_public_link(text, boolean);--> statement-breakpoint
DROP FUNCTION pg_temp.eis_public_query_component(text);
