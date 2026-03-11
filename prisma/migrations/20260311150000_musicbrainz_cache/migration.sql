CREATE TABLE IF NOT EXISTS "MusicBrainzSearchCache" (
    "id" TEXT NOT NULL,
    "cacheKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "artist" TEXT NOT NULL,
    "date" TEXT,
    "trackCount" INTEGER,
    "payloadJson" JSONB NOT NULL,
    "isNegative" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MusicBrainzSearchCache_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "MusicBrainzSearchCache_cacheKey_key"
    ON "MusicBrainzSearchCache"("cacheKey");

CREATE INDEX IF NOT EXISTS "MusicBrainzSearchCache_expiresAt_idx"
    ON "MusicBrainzSearchCache"("expiresAt");

CREATE TABLE IF NOT EXISTS "MusicBrainzTracklistCache" (
    "id" TEXT NOT NULL,
    "mbid" TEXT NOT NULL,
    "payloadJson" JSONB,
    "snapshotHash" TEXT,
    "isNegative" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MusicBrainzTracklistCache_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "MusicBrainzTracklistCache_mbid_key"
    ON "MusicBrainzTracklistCache"("mbid");

CREATE INDEX IF NOT EXISTS "MusicBrainzTracklistCache_expiresAt_idx"
    ON "MusicBrainzTracklistCache"("expiresAt");
