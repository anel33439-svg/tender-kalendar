import { expect, it } from "vitest";
import { createTestDb } from "../helpers/db";
import { eisSourceChecks, organizationMembers, organizations, pilotSettings, sourceSnapshots, tenderLots, users } from "../../db/schema";
import { eq, sql } from "drizzle-orm";
import { lotStatuses } from "../../domain/tenders/types";
import auction from "../fixtures/eis/44-auction.json";
import { createSourceJobs } from "../../jobs/source-sync";

it("reads health in one membership transaction regardless of notice count", async () => {
 const db = await createTestDb();
 try {
  const organizationId = crypto.randomUUID(), userId = crypto.randomUUID();
  await db.privilegedDb.insert(organizations).values({id:organizationId,name:"Bounded health",timezone:"Europe/Moscow"});
  await db.privilegedDb.insert(users).values({id:userId});
  await db.privilegedDb.insert(organizationMembers).values({organizationId,userId,role:"specialist"});
  const scope = db.db.forOrganization(userId,organizationId);
  for(let index=0;index<12;index++) {
   await scope.createNotice({source:"eis",sourceReference:String(index),law:"44_fz",procedure:"electronic_auction",title:"Health"});
  }
  let transactions = 0;
  let statementTimeout: string | undefined;
  const jobs = createSourceJobs({organizationId,userId}, async operation => {
   transactions++;
   return db.privilegedDb.transaction(async tx => {
    const result = await operation(tx);
    const [setting] = await tx.select({value:sql<string>`current_setting('statement_timeout')`}).from(sql`(select 1) as timeout_check`);
    statementTimeout = setting.value;
    return result;
   });
  });
  expect((await jobs.health(new Date())).sourceFreshness).toBe("stale");
  expect(transactions).toBe(1);
  expect(statementTimeout).toBe("2s");
 } finally { await db.close(); }
},20000);

it("preserves freshness boundaries, monitoring policy and tenant isolation with aggregated reads", async () => {
 const db = await createTestDb();
 try {
  const organizationId = crypto.randomUUID(), userId = crypto.randomUUID();
  await db.privilegedDb.insert(organizations).values({id:organizationId,name:"Health policy",timezone:"Europe/Moscow"});
  await db.privilegedDb.insert(users).values({id:userId});
  await db.privilegedDb.insert(organizationMembers).values({organizationId,userId,role:"specialist"});
  const scope = db.db.forOrganization(userId,organizationId);
  const now = new Date("2026-12-19T12:00:00Z");
  const notice = await scope.createNotice({source:"eis",sourceReference:auction.notice.registryNumber,law:"44_fz",procedure:"electronic_auction",title:"Policy"});
  await scope.applySourceChanges({noticeId:notice.id,snapshot:auction,detectedAt:now});
  for (const age of [-1, 0, 6*3600000, 6*3600000+1]) {
   const time = new Date(+now+age);
   expect((await scope.sourceJobs.health(time)).sourceFreshness).toBe(age<0 || age>6*3600000 ? "stale" : "fresh");
  }
  for (const status of lotStatuses) {
   await db.privilegedDb.update(tenderLots).set({status}).where(eq(tenderLots.noticeId,notice.id));
   const state = await scope.getSourceState(notice.id);
   expect((await scope.sourceJobs.health(now)).sourceFreshness, status).toBe(state.monitoringActive ? "fresh" : "not_monitored");
  }
  await db.privilegedDb.update(tenderLots).set({status:"found",sourceListed:false}).where(eq(tenderLots.noticeId,notice.id));
  expect((await scope.sourceJobs.health(now)).sourceFreshness).toBe("not_monitored");
  await db.privilegedDb.update(tenderLots).set({sourceListed:true}).where(eq(tenderLots.noticeId,notice.id));
  await db.privilegedDb.insert(pilotSettings).values({organizationId,monitoring:false});
  expect((await scope.sourceJobs.health(now)).sourceFreshness).toBe("not_monitored");
  await db.privilegedDb.update(pilotSettings).set({monitoring:true}).where(eq(pilotSettings.organizationId,organizationId));
  const state = await scope.getSourceState(notice.id);
  const payload = state.snapshot!.payload;
  await db.privilegedDb.update(sourceSnapshots).set({payload:{...payload,notice:{...payload.notice,cancelled:true}}})
   .where(eq(sourceSnapshots.id,state.snapshot!.id));
  expect((await scope.sourceJobs.health(now)).sourceFreshness).toBe("not_monitored");
  await db.privilegedDb.update(sourceSnapshots).set({payload}).where(eq(sourceSnapshots.id,state.snapshot!.id));
  await db.privilegedDb.update(eisSourceChecks).set({lastSuccessfulAt:null}).where(eq(eisSourceChecks.noticeId,notice.id));
  expect((await scope.sourceJobs.health(now)).sourceFreshness).toBe("stale");
  const otherOrganization = crypto.randomUUID();
  await db.privilegedDb.insert(organizations).values({id:otherOrganization,name:"Other health",timezone:"Europe/Moscow"});
  await db.privilegedDb.insert(organizationMembers).values({organizationId:otherOrganization,userId,role:"specialist"});
  const other = db.db.forOrganization(userId,otherOrganization);
  expect((await other.sourceJobs.health(now)).sourceFreshness).toBe("not_monitored");
 } finally { await db.close(); }
},20000);
it("health uses membership-scoped heartbeat and computes active source freshness without mutating checks", async () => {
 const db = await createTestDb();
 try {
  const organizationId = crypto.randomUUID(), userId = crypto.randomUUID();
  await db.privilegedDb.insert(organizations).values({id:organizationId,name:"Health",timezone:"Europe/Moscow"});
  await db.privilegedDb.insert(users).values({id:userId});
  await db.privilegedDb.insert(organizationMembers).values({organizationId,userId,role:"specialist"});
  const scope = db.db.forOrganization(userId,organizationId);
  const now = new Date("2026-12-19T12:00:00Z");
  expect(await scope.sourceJobs.health(now)).toEqual({lastSeenAt:null,sourceFreshness:"not_monitored"});
  await scope.sourceJobs.heartbeat(now);
  const notice = await scope.createNotice({source:"eis",sourceReference:auction.notice.registryNumber,law:"44_fz",procedure:"electronic_auction",title:"Health"});
  await scope.applySourceChanges({noticeId:notice.id,snapshot:auction,detectedAt:now});
  expect(await scope.sourceJobs.health(now)).toEqual({lastSeenAt:now,sourceFreshness:"fresh"});
  // A live probe evaluates source age in the database after the read starts.
  const current = new Date();
  await db.privilegedDb.update(eisSourceChecks).set({lastSuccessfulAt:current}).where(eq(eisSourceChecks.noticeId,notice.id));
  expect((await scope.sourceJobs.health()).sourceFreshness).toBe("fresh");
  await db.privilegedDb.update(eisSourceChecks).set({lastSuccessfulAt:now}).where(eq(eisSourceChecks.noticeId,notice.id));
  expect((await scope.sourceJobs.health(new Date(+now+6*3600000+1))).sourceFreshness).toBe("stale");
  await scope.recordSourceCheckFailure(notice.id,new Date(+now+1),"unavailable");
  await scope.recordSourceCheckFailure(notice.id,new Date(+now+2),"unavailable");
  expect((await scope.sourceJobs.health(new Date(+now+3))).sourceFreshness).toBe("stale");
  const other = db.db.forOrganization(crypto.randomUUID(),organizationId);
  await expect(other.sourceJobs.health(now)).rejects.toThrow();
 } finally {await db.close();}
},20000);
