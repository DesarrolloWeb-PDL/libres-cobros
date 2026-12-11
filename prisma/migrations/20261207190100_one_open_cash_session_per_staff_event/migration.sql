-- RAW SQL, intentionally outside the Prisma schema: Prisma cannot express a
-- partial unique index. It allows several cashiers per event but never the
-- SAME cashier twice concurrently, so a forgotten session cannot block
-- settlement forever (event-settlement: "any open session blocks settlement").
--
-- IMPORTANT: any future prisma migrate dev will propose DROPping this index
-- because the schema does not describe it. Do NOT accept that drop.
CREATE UNIQUE INDEX "EventCashSession_one_open_per_staff_event"
  ON "EventCashSession"("eventId", "staffId")
  WHERE "status" = 'OPEN';
