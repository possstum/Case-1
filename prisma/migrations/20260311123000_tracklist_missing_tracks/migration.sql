DO $$
BEGIN
    CREATE TYPE "ReleaseTracklistProvider" AS ENUM ('yandex_ru', 'musicbrainz');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END
$$;

DO $$
BEGIN
    CREATE TYPE "MissingTracksCompareSource" AS ENUM ('musicbrainz');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END
$$;

CREATE TABLE IF NOT EXISTS "ReleaseTracklistSnapshot" (
    "id" TEXT NOT NULL,
    "releaseItemId" TEXT NOT NULL,
    "provider" "ReleaseTracklistProvider" NOT NULL,
    "market" TEXT,
    "payloadJson" JSONB NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "hash" TEXT NOT NULL,
    CONSTRAINT "ReleaseTracklistSnapshot_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ReleaseTracklistSnapshot_releaseItemId_fkey" FOREIGN KEY ("releaseItemId")
        REFERENCES "ReleaseItem"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "ReleaseTracklistSnapshot_releaseItemId_provider_market_fetchedAt_idx"
    ON "ReleaseTracklistSnapshot"("releaseItemId", "provider", "market", "fetchedAt" DESC);

CREATE INDEX IF NOT EXISTS "ReleaseTracklistSnapshot_provider_market_fetchedAt_idx"
    ON "ReleaseTracklistSnapshot"("provider", "market", "fetchedAt" DESC);

CREATE TABLE IF NOT EXISTS "MissingTracksInMarket" (
    "id" TEXT NOT NULL,
    "releaseItemId" TEXT NOT NULL,
    "homeMarket" TEXT NOT NULL,
    "compareSource" "MissingTracksCompareSource" NOT NULL,
    "missingTracksJson" JSONB NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "evidenceMode" TEXT NOT NULL DEFAULT 'confirmed',
    "evidencePayloadJson" JSONB,
    CONSTRAINT "MissingTracksInMarket_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MissingTracksInMarket_releaseItemId_fkey" FOREIGN KEY ("releaseItemId")
        REFERENCES "ReleaseItem"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "MissingTracksInMarket_releaseItemId_homeMarket_compareSource_key"
    ON "MissingTracksInMarket"("releaseItemId", "homeMarket", "compareSource");

CREATE INDEX IF NOT EXISTS "MissingTracksInMarket_homeMarket_compareSource_computedAt_idx"
    ON "MissingTracksInMarket"("homeMarket", "compareSource", "computedAt" DESC);
