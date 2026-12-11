-- Redemption state lives ONLY in EventRedemption (design D3).
-- EventTicket.redeemedAt was a second copy of the same fact and could drift
-- from the @@unique([token, kind]) constraint that is the real defense.
ALTER TABLE "EventTicket" DROP COLUMN "redeemedAt";
