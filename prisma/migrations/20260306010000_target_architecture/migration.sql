-- Phase 2: target architecture schema extensions

ALTER TABLE "ReleaseItem"
    ADD COLUMN IF NOT EXISTS "canonicalTitle" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "canonicalArtist" TEXT NOT NULL DEFAULT '';

UPDATE "ReleaseItem"
SET
    "canonicalTitle" = CASE WHEN "canonicalTitle" = '' THEN LOWER("title") ELSE "canonicalTitle" END,
    "canonicalArtist" = CASE WHEN "canonicalArtist" = '' THEN LOWER("artist") ELSE "canonicalArtist" END;

ALTER TABLE "ReleaseSourceVariant"
    ADD COLUMN IF NOT EXISTS "provider" TEXT,
    ADD COLUMN IF NOT EXISTS "providerId" TEXT,
    ADD COLUMN IF NOT EXISTS "externalUrl" TEXT,
    ADD COLUMN IF NOT EXISTS "market" TEXT,
    ADD COLUMN IF NOT EXISTS "durationMs" INTEGER,
    ADD COLUMN IF NOT EXISTS "isrc" TEXT,
    ADD COLUMN IF NOT EXISTS "upc" TEXT,
    ADD COLUMN IF NOT EXISTS "isPlayable" BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS "streamType" TEXT,
    ADD COLUMN IF NOT EXISTS "streamUrl" TEXT,
    ADD COLUMN IF NOT EXISTS "streamExpiresAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "title" TEXT,
    ADD COLUMN IF NOT EXISTS "artist" TEXT,
    ADD COLUMN IF NOT EXISTS "coverUrl" TEXT;

UPDATE "ReleaseSourceVariant"
SET
    "provider" = COALESCE("provider", "sourceProvider"),
    "providerId" = COALESCE("providerId", "sourceId"),
    "externalUrl" = COALESCE("externalUrl", "url");

CREATE TABLE IF NOT EXISTS "AvailabilityCache" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AvailabilityCache_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AvailabilityCache_provider_providerId_market_key"
    ON "AvailabilityCache"("provider", "providerId", "market");
CREATE INDEX IF NOT EXISTS "AvailabilityCache_market_status_checkedAt_idx"
    ON "AvailabilityCache"("market", "status", "checkedAt" DESC);

CREATE TABLE IF NOT EXISTS "StreamResolveCache" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "streamType" TEXT NOT NULL,
    "streamUrl" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3) NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StreamResolveCache_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "StreamResolveCache_provider_providerId_streamType_streamUrl_key"
    ON "StreamResolveCache"("provider", "providerId", "streamType", "streamUrl");
CREATE INDEX IF NOT EXISTS "StreamResolveCache_expiresAt_idx"
    ON "StreamResolveCache"("expiresAt");

CREATE TABLE IF NOT EXISTS "CatalogCandidate" (
    "id" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "artist" TEXT NOT NULL,
    "isrc" TEXT,
    "upc" TEXT,
    "releaseDate" TIMESTAMP(3),
    "discoveredFrom" TEXT NOT NULL,
    "discoveredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CatalogCandidate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CatalogCandidate_provider_externalId_discoveredFrom_key"
    ON "CatalogCandidate"("provider", "externalId", "discoveredFrom");
CREATE INDEX IF NOT EXISTS "CatalogCandidate_discoveredAt_idx"
    ON "CatalogCandidate"("discoveredAt" DESC);

CREATE TABLE IF NOT EXISTS "MissingInMarket" (
    "id" TEXT NOT NULL,
    "releaseItemId" TEXT NOT NULL,
    "homeMarket" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "score" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MissingInMarket_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "MissingInMarket_releaseItemId_homeMarket_key"
    ON "MissingInMarket"("releaseItemId", "homeMarket");
CREATE INDEX IF NOT EXISTS "MissingInMarket_homeMarket_score_lastSeenAt_idx"
    ON "MissingInMarket"("homeMarket", "score" DESC, "lastSeenAt" DESC);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'MissingInMarket_releaseItemId_fkey'
    ) THEN
        ALTER TABLE "MissingInMarket"
            ADD CONSTRAINT "MissingInMarket_releaseItemId_fkey"
            FOREIGN KEY ("releaseItemId") REFERENCES "ReleaseItem"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- Backfill legacy Yandex availability to AvailabilityCache (RU default)
INSERT INTO "AvailabilityCache"
("id", "provider", "providerId", "market", "status", "checkedAt", "source", "reason", "createdAt", "updatedAt")
SELECT
    md5(random()::text || clock_timestamp()::text || "trackId")::text,
    'yandex',
    "trackId",
    'RU',
    CASE WHEN "isAvailable" THEN 'AVAILABLE' ELSE 'UNAVAILABLE' END,
    "lastChecked",
    'worker',
    'legacy_backfill',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "YandexPresenceCache"
ON CONFLICT ("provider", "providerId", "market") DO NOTHING;

CREATE UNIQUE INDEX IF NOT EXISTS "ReleaseSourceVariant_provider_providerId_market_key"
    ON "ReleaseSourceVariant"("provider", "providerId", "market");
CREATE INDEX IF NOT EXISTS "ReleaseSourceVariant_provider_providerId_idx"
    ON "ReleaseSourceVariant"("provider", "providerId");
