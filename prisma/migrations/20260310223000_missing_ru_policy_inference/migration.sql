ALTER TABLE "MissingInMarket"
    ADD COLUMN IF NOT EXISTS "policyScore" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "evidencePayload" JSONB;

CREATE INDEX IF NOT EXISTS "MissingInMarket_homeMarket_compareMarketsKey_evidenceMode_score_idx"
    ON "MissingInMarket"("homeMarket", "compareMarketsKey", "evidenceMode", score DESC, "computedAt" DESC);
