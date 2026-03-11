ALTER TABLE "MissingInMarket"
    ADD COLUMN IF NOT EXISTS "compareMarketsKey" TEXT NOT NULL DEFAULT 'US,GB,DE',
    ADD COLUMN IF NOT EXISTS "missingPlatforms" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN IF NOT EXISTS "evidenceMode" TEXT NOT NULL DEFAULT 'confirmed',
    ADD COLUMN IF NOT EXISTS "evidenceReason" TEXT,
    ADD COLUMN IF NOT EXISTS "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'legacy';

UPDATE "MissingInMarket"
SET
    "compareMarketsKey" = COALESCE(NULLIF("compareMarketsKey", ''), 'US,GB,DE'),
    "missingPlatforms" = COALESCE("missingPlatforms", ARRAY[]::TEXT[]),
    "evidenceMode" = COALESCE(NULLIF("evidenceMode", ''), 'confirmed'),
    "computedAt" = COALESCE("computedAt", "updatedAt"),
    "source" = COALESCE(NULLIF("source", ''), 'legacy')
WHERE true;

CREATE INDEX IF NOT EXISTS "MissingInMarket_homeMarket_compareMarketsKey_score_computedAt_idx"
    ON "MissingInMarket"("homeMarket", "compareMarketsKey", score DESC, "computedAt" DESC);
