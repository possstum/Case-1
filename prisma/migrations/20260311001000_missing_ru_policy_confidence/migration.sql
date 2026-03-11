ALTER TABLE "MissingInMarket"
    ADD COLUMN IF NOT EXISTS "policyConfidence" TEXT;

UPDATE "MissingInMarket"
SET "policyConfidence" = 'HIGH'
WHERE "evidenceMode" = 'policy'
  AND "policyConfidence" IS NULL;

CREATE INDEX IF NOT EXISTS "MissingInMarket_homeMarket_compareMarketsKey_evidenceMode_policyConfidence_score_idx"
    ON "MissingInMarket"("homeMarket", "compareMarketsKey", "evidenceMode", "policyConfidence", score DESC, "computedAt" DESC);
