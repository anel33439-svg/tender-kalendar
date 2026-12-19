import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { PgliteSession } from "drizzle-orm/pglite/session";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createTenantBoundary } from "../../db/client";
import * as schema from "../../db/schema";
import { defaultProcedureRules } from "../../domain/documents/templates";
import { normalizeSnapshot, snapshotHash } from "../../domain/sources/diff";
import auction from "../fixtures/eis/44-auction.json";

const organizationId = "00000000-0000-4000-8000-00000000700a";
const userId = "00000000-0000-4000-8000-00000000700b";
const detectedAt = new Date("2026-08-27T08:00:00Z");
const initialCheck = new Date("2026-08-17T08:00:00Z");

async function setupLegacy() {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  const config = { migrationsFolder: fileURLToPath(new URL("../../db/migrations", import.meta.url)) };
  try {
    const dialect = new PgDialect();
    const session = new PgliteSession<Record<string, never>, Record<string, never>>(client, dialect, undefined);
    await dialect.migrate(readMigrationFiles(config).slice(0, 8), session, config);
    await db.insert(schema.organizations).values({ id: organizationId, name: "Legacy Company", timezone: "Europe/Moscow" });
    await db.insert(schema.users).values({ id: userId });
    await db.insert(schema.organizationMembers).values({ organizationId, userId, role: "specialist" });
    const [notice] = await db.insert(schema.tenderNotices).values({
      organizationId, source: "eis", sourceReference: auction.notice.registryNumber, title: auction.notice.title,
      law: "44_fz", procedure: "electronic_auction",
    }).returning();
    const baseline = normalizeSnapshot(auction);
    const { rows: [lot] } = await db.execute<{ id: string }>(sql`
      insert into tender_lots (organization_id, notice_id, lot_number, source_lot_id, title, status, source_submission_at)
      values (${organizationId}, ${notice.id}, '1', 'lot-1', 'Legacy lot', 'preparation', ${baseline.notice.lots[0].submissionAt})
      returning id
    `);
    async function saveBaseline(payload: typeof baseline) {
      const [snapshot] = await db.insert(schema.sourceSnapshots).values({
        organizationId, noticeId: notice.id, providerSnapshotId: payload.id,
        contentHash: snapshotHash(payload), payload, detectedAt: initialCheck,
      }).returning();
      await db.insert(schema.eisSourceChecks).values({ organizationId, noticeId: notice.id,
        currentSnapshotId: snapshot.id, lastAttemptedAt: initialCheck, lastSuccessfulAt: initialCheck });
      return snapshot;
    }
    return { db, client, upgrade: () => migrate(db, config), notice, lot, baseline, saveBaseline,
      scope: createTenantBoundary(db).forOrganization(userId, organizationId) };
  } catch (error) {
    await client.close();
    throw error;
  }
}

it("removes legacy signed URL copies before replay and before recording subsequent diffs", async () => {
  const { db, client, upgrade, notice, baseline, saveBaseline, scope } = await setupLegacy();
  try {
    const signedDocument = "https://documents.example.test/secret?X-Amz-Signature=synthetic-url-credential";
    const signedPlatform = "https://platform.example.test/item#access_token=synthetic-url-credential";
    const publicDocument = "https://documents.example.test/public?id=7";
    const payload = { ...baseline, notice: { ...baseline.notice,
      platformUrl: signedPlatform, documentLinks: [publicDocument, signedDocument],
      lots: [{ ...baseline.notice.lots[0], documentLinks: [signedDocument] }],
    } };
    const stored = await saveBaseline(payload);
    await db.update(schema.tenderNotices).set({ platformUrl: signedPlatform }).where(eq(schema.tenderNotices.id, notice.id));
    await db.execute(sql`insert into source_changes
      (organization_id,notice_id,snapshot_id,field,old_value,new_value,fingerprint,detected_at,affected_task_ids)
      values (${organizationId}, ${notice.id}, ${stored.id}, 'documentLinks', ${JSON.stringify([signedDocument])}::jsonb,
        ${JSON.stringify([publicDocument, signedDocument])}::jsonb, 'historical', ${initialCheck.toISOString()}, '{}')`);
    await upgrade();
    const repaired = { ...baseline, notice: { ...baseline.notice, documentLinks: [publicDocument],
      lots: [{ ...baseline.notice.lots[0], documentLinks: [] }],
    } };
    const [clean] = await db.select().from(schema.sourceSnapshots);
    expect.soft(JSON.stringify(clean.payload)).not.toContain("synthetic-url-credential");
    expect.soft(clean.payload.notice.documentLinks).toEqual([publicDocument]);
    expect.soft(JSON.stringify(await scope.getNotice(notice.id))).not.toContain("synthetic-url-credential");
    expect.soft(JSON.stringify(await scope.listSourceChanges(notice.id))).not.toContain("synthetic-url-credential");
    expect(await scope.applySourceChanges({ noticeId: notice.id, snapshot: repaired, detectedAt: initialCheck }))
      .toMatchObject({ disposition: "replayed", changes: [] });
    const patch = { id: "source-clean", notice: { ...repaired.notice, updatedAt: detectedAt.toISOString(),
      lots: [{ ...repaired.notice.lots[0], documentLinks: ["https://documents.example.test/revised"] }],
    } };
    const change = await scope.applySourceChanges({ noticeId: notice.id, snapshot: patch, detectedAt });
    expect(change.changes).toEqual([expect.objectContaining({ field: "documentLinks", oldValue: [],
      newValue: ["https://documents.example.test/revised"] })]);
    expect(JSON.stringify(await scope.listSourceChanges(notice.id))).not.toContain("synthetic-url-credential");
    expect(await scope.applySourceChanges({ noticeId: notice.id, snapshot: repaired, detectedAt }))
      .toMatchObject({ disposition: "stale", changes: [] });
  } finally {
    await client.close();
  }
}, 15_000);

it("retains historical dependencies when restoring an acquisition from an edited legacy template", async () => {
  const { db, client, upgrade, notice, lot, baseline, saveBaseline, scope } = await setupLegacy();
  try {
    await saveBaseline(baseline);
    const editedRules = defaultProcedureRules.tasks.map((rule) => {
      if (rule.key === "technical_proposal") return { ...rule, prerequisites: ["tax_certificate"] };
      if (rule.key === "technical_proposal_check") return { ...rule, prerequisites: [] };
      if (rule.key === "tax_certificate") return { ...rule, prerequisites: ["technical_proposal_check"] };
      return rule;
    });
    const [template] = await db.insert(schema.procedureTemplates).values({ organizationId,
      procedure: "electronic_auction", documents: [], tasks: editedRules,
    }).returning();
    await db.execute(sql`insert into lot_participation_plans (organization_id, lot_id, template_id)
      values (${organizationId}, ${lot.id}, ${template.id})`);
    const { rows: [technical, check] } = await db.execute<{ id: string }>(sql`insert into lot_tasks
      (organization_id, lot_id, key, title, phase, anchor, duration_basis, duration_unit, duration_amount, schedule_state)
      values (${organizationId}, ${lot.id}, 'technical_proposal', 'Prepare', 'participation', 'submission',
        'anchor_offset', 'business_days', 7, 'normal'),
        (${organizationId}, ${lot.id}, 'technical_proposal_check', 'Review', 'participation', 'submission',
        'anchor_offset', 'calendar_days', 3, 'normal') returning id`);
    await db.insert(schema.lotTaskDependencies).values({
      organizationId, lotId: lot.id, taskId: check.id, prerequisiteId: technical.id,
    });
    await db.execute(sql`insert into dossier_documents (organization_id, type, title, external_url, expires_on)
      values (${organizationId}, 'tax_clearance', 'Tax clearance', 'https://disk.yandex.ru/d/document', '2026-08-28')`);
    await upgrade();
    const snapshot = { id: "after-extension", notice: { ...baseline.notice, updatedAt: detectedAt.toISOString(),
      lots: [{ ...baseline.notice.lots[0], submissionAt: "2026-09-02T08:00:00Z" }],
    } };
    const applied = await scope.applySourceChanges({ noticeId: notice.id, snapshot, detectedAt });
    expect(applied.disposition).toBe("applied");
    expect(await scope.getLot(lot.id)).toMatchObject({ sourceSubmissionAt: new Date("2026-09-02T08:00:00Z") });
    const plan = await scope.getParticipationPlan(lot.id);
    const restored = plan?.tasks.find((task) => task.key === "tax_certificate");
    expect(restored).toMatchObject({ scheduleState: "critical_insufficient_time" });
    expect(plan?.dependencies).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskId: check.id, prerequisiteId: technical.id }),
      expect.objectContaining({ taskId: technical.id, prerequisiteId: restored?.id }),
    ]));
    expect(plan?.dependencies).not.toContainEqual(expect.objectContaining({
      taskId: restored?.id, prerequisiteId: check.id,
    }));
  } finally {
    await client.close();
  }
}, 15_000);

it("canonicalizes safe legacy query spellings and replays the same revision after upgrading", async () => {
  const { db, client, upgrade, notice, baseline, saveBaseline, scope } = await setupLegacy();
  try {
    const rawLinks = [
      "https://documents.example.test/amp?id=7&",
      "https://documents.example.test/encoded?%69d=%37",
      "https://documents.example.test/empty?",
      "https://documents.example.test/mixed?&&regNumber=8&&%69d=%37&",
    ];
    const canonicalLinks = [
      "https://documents.example.test/amp?id=7",
      "https://documents.example.test/empty",
      "https://documents.example.test/encoded?id=7",
      "https://documents.example.test/mixed?id=7&regNumber=8",
    ];
    const payload = { ...baseline, notice: { ...baseline.notice, documentLinks: rawLinks,
      lots: [{ ...baseline.notice.lots[0], documentLinks: rawLinks }],
    } };
    const stored = await saveBaseline(payload);
    await db.execute(sql`insert into source_changes
      (organization_id,notice_id,snapshot_id,field,old_value,new_value,fingerprint,detected_at,affected_task_ids)
      values (${organizationId}, ${notice.id}, ${stored.id}, 'documentLinks', ${JSON.stringify([])}::jsonb,
        ${JSON.stringify(rawLinks)}::jsonb, 'public-hrefs', ${initialCheck.toISOString()}, '{}')`);
    await upgrade();

    const [migrated] = await db.select().from(schema.sourceSnapshots);
    expect.soft(migrated.payload.notice.documentLinks).toEqual(canonicalLinks);
    expect.soft(migrated.payload.notice.lots[0].documentLinks).toEqual(canonicalLinks);
    expect.soft(normalizeSnapshot(payload).notice.documentLinks).toEqual(canonicalLinks);
    expect.soft(await scope.listSourceChanges(notice.id)).toEqual([
      expect.objectContaining({ fingerprint: "public-hrefs", newValue: canonicalLinks }),
    ]);
    expect(await scope.applySourceChanges({ noticeId: notice.id, snapshot: payload, detectedAt }))
      .toMatchObject({ disposition: "replayed", changes: [] });
    expect(await db.select().from(schema.sourceSnapshots)).toHaveLength(1);
    expect(await scope.listSourceChanges(notice.id)).toHaveLength(1);
  } finally {
    await client.close();
  }
}, 15_000);
