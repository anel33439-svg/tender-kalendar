import { expect, it } from "vitest";
import { createTestDb } from "../helpers/db";
import { organizationMembers, organizations, users } from "../../db/schema";
import auction from "../fixtures/eis/44-auction.json";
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
  expect((await scope.sourceJobs.health(new Date(+now+6*3600000+1))).sourceFreshness).toBe("stale");
  await scope.recordSourceCheckFailure(notice.id,new Date(+now+1),"unavailable");
  await scope.recordSourceCheckFailure(notice.id,new Date(+now+2),"unavailable");
  expect((await scope.sourceJobs.health(new Date(+now+3))).sourceFreshness).toBe("stale");
  const other = db.db.forOrganization(crypto.randomUUID(),organizationId);
  await expect(other.sourceJobs.health(now)).rejects.toThrow();
 } finally {await db.close();}
},20000);
