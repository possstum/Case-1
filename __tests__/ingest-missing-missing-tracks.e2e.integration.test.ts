/* eslint-disable @typescript-eslint/no-explicit-any */
import { webcrypto } from "node:crypto";

type ReleaseRow = {
    id: string;
    title: string;
    artist: string;
    release: Date | null;
    createdAt: Date;
    coverUrl: string | null;
    variants: Array<{
        sourceProvider: string;
        sourceId: string;
        provider: string | null;
        providerId: string | null;
    }>;
};

type MissingIndexRow = {
    releaseItemId: string;
    homeMarket: string;
    computedAt: Date;
    updatedAt: Date;
    score: number;
};

type SnapshotRow = {
    id: string;
    releaseItemId: string;
    provider: "yandex_ru" | "musicbrainz";
    market: string | null;
    payloadJson: unknown;
    fetchedAt: Date;
    hash: string;
};

type MissingTracksRow = {
    id: string;
    releaseItemId: string;
    homeMarket: string;
    compareSource: "musicbrainz";
    missingTracksJson: unknown;
    computedAt: Date;
    evidenceMode: string;
    evidencePayloadJson: unknown;
};

type SearchCacheRow = {
    cacheKey: string;
    title: string;
    artist: string;
    date: string | null;
    trackCount: number | null;
    payloadJson: unknown;
    isNegative: boolean;
    reason: string | null;
    expiresAt: Date;
};

type TracklistCacheRow = {
    mbid: string;
    payloadJson: unknown;
    snapshotHash: string | null;
    isNegative: boolean;
    reason: string | null;
    expiresAt: Date;
};

const releases = new Map<string, ReleaseRow>();
const missingIndex = new Map<string, MissingIndexRow>();
const snapshots: SnapshotRow[] = [];
const missingTracksRows = new Map<string, MissingTracksRow>();
const searchCache = new Map<string, SearchCacheRow>();
const tracklistCache = new Map<string, TracklistCacheRow>();

function missingTracksKey(releaseItemId: string, homeMarket: string, compareSource: string): string {
    return `${releaseItemId}|${homeMarket}|${compareSource}`;
}

function compareDatesDesc(left: Date, right: Date): number {
    return right.getTime() - left.getTime();
}

function isCursorMatch(row: MissingIndexRow, where: any): boolean {
    if (!where?.OR || !Array.isArray(where.OR)) return true;

    const computedLt = where.OR[0]?.computedAt?.lt;
    const computedEqUpdatedLt = where.OR[1];
    const computedEqUpdatedEqReleaseGt = where.OR[2];

    if (computedLt instanceof Date && row.computedAt < computedLt) return true;

    if (
        computedEqUpdatedLt?.computedAt instanceof Date
        && computedEqUpdatedLt?.updatedAt?.lt instanceof Date
        && row.computedAt.getTime() === computedEqUpdatedLt.computedAt.getTime()
        && row.updatedAt < computedEqUpdatedLt.updatedAt.lt
    ) {
        return true;
    }

    if (
        computedEqUpdatedEqReleaseGt?.computedAt instanceof Date
        && computedEqUpdatedEqReleaseGt?.updatedAt instanceof Date
        && typeof computedEqUpdatedEqReleaseGt?.releaseItemId?.gt === "string"
        && row.computedAt.getTime() === computedEqUpdatedEqReleaseGt.computedAt.getTime()
        && row.updatedAt.getTime() === computedEqUpdatedEqReleaseGt.updatedAt.getTime()
        && row.releaseItemId > computedEqUpdatedEqReleaseGt.releaseItemId.gt
    ) {
        return true;
    }

    return false;
}

jest.mock("../lib/prisma", () => ({
    prisma: {
        missingInMarket: {
            findMany: jest.fn(async (args: any) => {
                const rows = Array.from(missingIndex.values())
                    .filter((row) => row.homeMarket === args.where.homeMarket)
                    .filter((row) => isCursorMatch(row, args.where))
                    .sort((left, right) => {
                        const computedOrder = compareDatesDesc(left.computedAt, right.computedAt);
                        if (computedOrder !== 0) return computedOrder;
                        const updatedOrder = compareDatesDesc(left.updatedAt, right.updatedAt);
                        if (updatedOrder !== 0) return updatedOrder;
                        return left.releaseItemId.localeCompare(right.releaseItemId);
                    })
                    .slice(0, args.take ?? 100);

                return rows.map((row) => ({
                    releaseItemId: row.releaseItemId,
                    computedAt: row.computedAt,
                    updatedAt: row.updatedAt,
                }));
            }),
        },
        releaseItem: {
            findUnique: jest.fn(async (args: any) => {
                const row = releases.get(args.where.id);
                if (!row) return null;
                return {
                    id: row.id,
                    title: row.title,
                    artist: row.artist,
                    release: row.release,
                };
            }),
        },
        releaseTracklistSnapshot: {
            findFirst: jest.fn(async (args: any) => {
                const rows = snapshots
                    .filter((row) => (
                        row.releaseItemId === args.where.releaseItemId
                        && row.provider === args.where.provider
                        && row.market === args.where.market
                    ))
                    .sort((left, right) => compareDatesDesc(left.fetchedAt, right.fetchedAt));
                return rows[0] ?? null;
            }),
            create: jest.fn(async (args: any) => {
                snapshots.push(args.data);
                return args.data;
            }),
            update: jest.fn(async (args: any) => {
                const row = snapshots.find((item) => item.id === args.where.id);
                if (!row) throw new Error("SNAPSHOT_NOT_FOUND");
                Object.assign(row, args.data);
                return row;
            }),
        },
        missingTracksInMarket: {
            findUnique: jest.fn(async (args: any) => {
                const key = missingTracksKey(
                    args.where.releaseItemId_homeMarket_compareSource.releaseItemId,
                    args.where.releaseItemId_homeMarket_compareSource.homeMarket,
                    args.where.releaseItemId_homeMarket_compareSource.compareSource
                );
                return missingTracksRows.get(key) ?? null;
            }),
            upsert: jest.fn(async (args: any) => {
                const key = missingTracksKey(
                    args.where.releaseItemId_homeMarket_compareSource.releaseItemId,
                    args.where.releaseItemId_homeMarket_compareSource.homeMarket,
                    args.where.releaseItemId_homeMarket_compareSource.compareSource
                );
                const existing = missingTracksRows.get(key);
                const next = existing
                    ? {
                        ...existing,
                        ...args.update,
                    }
                    : {
                        ...args.create,
                    };
                missingTracksRows.set(key, next);
                return next;
            }),
        },
        musicBrainzSearchCache: {
            findUnique: jest.fn(async (args: any) => searchCache.get(args.where.cacheKey) ?? null),
            upsert: jest.fn(async (args: any) => {
                const existing = searchCache.get(args.where.cacheKey);
                const next = existing
                    ? {
                        ...existing,
                        ...args.update,
                    }
                    : {
                        ...args.create,
                    };
                searchCache.set(args.where.cacheKey, next);
                return next;
            }),
            delete: jest.fn(async (args: any) => {
                searchCache.delete(args.where.cacheKey);
                return {};
            }),
        },
        musicBrainzTracklistCache: {
            findUnique: jest.fn(async (args: any) => tracklistCache.get(args.where.mbid) ?? null),
            upsert: jest.fn(async (args: any) => {
                const existing = tracklistCache.get(args.where.mbid);
                const next = existing
                    ? {
                        ...existing,
                        ...args.update,
                    }
                    : {
                        ...args.create,
                    };
                tracklistCache.set(args.where.mbid, next);
                return next;
            }),
            delete: jest.fn(async (args: any) => {
                tracklistCache.delete(args.where.mbid);
                return {};
            }),
        },
    },
}));

import { runMissingRuIngestion } from "../lib/services/missingRuIngestionService";
import { runTracklistMissingBackfill } from "../lib/services/tracklistMissingService";
import { GET as missingTracksRouteGet } from "../app/api/releases/[id]/missing-tracks/route";
import { redis } from "../lib/redis";

if (!globalThis.crypto) {
    Object.defineProperty(globalThis, "crypto", {
        value: webcrypto,
        configurable: true,
    });
}

describe("e2e ingestion -> missing index -> missing-tracks", () => {
    const prevRetryAttempts = process.env.MUSICBRAINZ_RETRY_ATTEMPTS;

    beforeEach(async () => {
        releases.clear();
        missingIndex.clear();
        snapshots.splice(0, snapshots.length);
        missingTracksRows.clear();
        searchCache.clear();
        tracklistCache.clear();

        await redis.del("missing_ru_tracklist_backfill_cursor:RU:full");
        process.env.MUSICBRAINZ_RETRY_ATTEMPTS = "1";
    });

    afterAll(() => {
        if (typeof prevRetryAttempts === "string") {
            process.env.MUSICBRAINZ_RETRY_ATTEMPTS = prevRetryAttempts;
        } else {
            delete process.env.MUSICBRAINZ_RETRY_ATTEMPTS;
        }
    });

    test("runs ingestion and validates /missing-tracks consistency", async () => {
        const candidate = {
            seedSource: "db_recent" as const,
            provider: "youtube" as const,
            providerId: "yt_e2e_1",
            title: "Aurora Signals",
            artist: "Helix",
            coverUrl: null,
            releaseDate: new Date("2026-03-01T00:00:00.000Z"),
            externalUrl: "https://youtube.com/watch?v=yt_e2e_1",
            discoveredAt: new Date("2026-03-10T00:00:00.000Z"),
            releaseType: "track" as const,
        };

        await runMissingRuIngestion(
            {
                daysBack: 2,
                homeMarket: "RU",
                compareMarkets: ["US", "GB", "DE"],
                maxCandidates: 50,
                dryRun: false,
                requestId: "e2e-main",
            },
            {
                fetchDbRecentCandidates: async () => ({ candidates: [candidate] } as never),
                fetchDiscoveryFeedCandidates: async () => ({ candidates: [] } as never),
                fetchYouTubeSeedCandidates: async () => ({ candidates: [] } as never),
                fetchYandexSeedCandidates: async () => ({ candidates: [] } as never),
                fetchExistingVariants: async () => [],
                upsertCanonicalRelease: async ({ candidate: seed }) => {
                    const releaseItemId = "rel_e2e_1";
                    const release: ReleaseRow = {
                        id: releaseItemId,
                        title: seed.title,
                        artist: seed.artist,
                        coverUrl: null,
                        release: new Date("2026-03-01T00:00:00.000Z"),
                        createdAt: new Date("2026-03-01T00:00:00.000Z"),
                        variants: [
                            {
                                sourceProvider: seed.provider,
                                sourceId: seed.providerId,
                                provider: seed.provider,
                                providerId: seed.providerId,
                            },
                        ],
                    };
                    releases.set(releaseItemId, release);
                    return releaseItemId;
                },
                fetchReleasesByIds: async ({ releaseItemIds }) => releaseItemIds
                    .map((id) => releases.get(id))
                    .filter((row): row is ReleaseRow => Boolean(row)),
                fetchAvailabilityRows: async ({ pairs, markets }) => {
                    return pairs.flatMap((pair) => markets.map((market) => ({
                        provider: pair.provider,
                        providerId: pair.providerId,
                        market,
                        status: market === "RU" ? "UNAVAILABLE" : "AVAILABLE",
                        reason: market === "RU" ? "YOUTUBE_REGION_BLOCKED" : "YOUTUBE_REGION_ALLOWED",
                    })));
                },
                upsertMissingRow: async (row) => {
                    missingIndex.set(`${row.releaseItemId}|${row.homeMarket}`, {
                        releaseItemId: row.releaseItemId,
                        homeMarket: row.homeMarket,
                        computedAt: row.computedAt,
                        updatedAt: row.computedAt,
                        score: row.score,
                    });
                },
                deleteMissingRow: async ({ releaseItemId, homeMarket }) => {
                    missingIndex.delete(`${releaseItemId}|${homeMarket}`);
                },
            }
        );

        expect(missingIndex.size).toBeGreaterThan(0);

        const backfill = await runTracklistMissingBackfill(
            {
                homeMarket: "RU",
                limit: 5,
                mode: "full",
                requestId: "e2e-main",
            },
            {
                now: () => new Date("2026-03-11T10:00:00.000Z"),
                yandexClient: {
                    searchAlbums: jest.fn().mockResolvedValue([
                        {
                            albumId: "ya_album_1",
                            title: "Aurora Signals",
                            artist: "Helix",
                            trackCount: 3,
                            year: 2026,
                        },
                    ]),
                    fetchAlbumTracklist: jest.fn().mockResolvedValue({
                        albumId: "ya_album_1",
                        title: "Aurora Signals",
                        artist: "Helix",
                        trackCount: 3,
                        year: 2026,
                        tracks: [
                            { id: "ya_1", title: "Intro", artist: "Helix", position: 1, durationMs: 120000 },
                            { id: "ya_2", title: "Signal", artist: "Helix", position: 2, durationMs: 180000 },
                            { id: "ya_3", title: "Outro", artist: "Helix", position: 3, durationMs: 150000 },
                        ],
                    }),
                },
                musicBrainzClient: {
                    searchReleases: jest.fn().mockResolvedValue([
                        {
                            mbid: "mbid_e2e_1",
                            title: "Aurora Signals",
                            artist: "Helix",
                            date: "2026-03-01",
                            trackCount: 4,
                        },
                    ]),
                    fetchReleaseTracklist: jest.fn().mockResolvedValue({
                        mbid: "mbid_e2e_1",
                        title: "Aurora Signals",
                        artist: "Helix",
                        date: "2026-03-01",
                        trackCount: 4,
                        tracks: [
                            { title: "Intro", artist: "Helix", position: 1, durationMs: 120000, recordingId: "r1" },
                            { title: "Signal", artist: "Helix", position: 2, durationMs: 180000, recordingId: "r2" },
                            { title: "Interlude", artist: "Helix", position: 3, durationMs: 90000, recordingId: "r3" },
                            { title: "Outro", artist: "Helix", position: 4, durationMs: 150000, recordingId: "r4" },
                        ],
                    }),
                },
            }
        );

        expect(backfill.processedReleases).toBeGreaterThan(0);

        // Force a second refresh window to exercise MB cache hit path.
        await runTracklistMissingBackfill(
            {
                homeMarket: "RU",
                limit: 5,
                mode: "tracklist_refresh_only",
                requestId: "e2e-main-refresh-hit",
            },
            {
                now: () => new Date("2026-03-13T10:00:00.000Z"),
                yandexClient: {
                    searchAlbums: jest.fn().mockResolvedValue([
                        {
                            albumId: "ya_album_1",
                            title: "Aurora Signals",
                            artist: "Helix",
                            trackCount: 3,
                            year: 2026,
                        },
                    ]),
                    fetchAlbumTracklist: jest.fn().mockResolvedValue({
                        albumId: "ya_album_1",
                        title: "Aurora Signals",
                        artist: "Helix",
                        trackCount: 3,
                        year: 2026,
                        tracks: [
                            { id: "ya_1", title: "Intro", artist: "Helix", position: 1, durationMs: 120000 },
                            { id: "ya_2", title: "Signal", artist: "Helix", position: 2, durationMs: 180000 },
                            { id: "ya_3", title: "Outro", artist: "Helix", position: 3, durationMs: 150000 },
                        ],
                    }),
                },
                musicBrainzClient: {
                    searchReleases: jest.fn().mockResolvedValue([
                        {
                            mbid: "mbid_e2e_1",
                            title: "Aurora Signals",
                            artist: "Helix",
                            date: "2026-03-01",
                            trackCount: 4,
                        },
                    ]),
                    fetchReleaseTracklist: jest.fn().mockResolvedValue({
                        mbid: "mbid_e2e_1",
                        title: "Aurora Signals",
                        artist: "Helix",
                        date: "2026-03-01",
                        trackCount: 4,
                        tracks: [
                            { title: "Intro", artist: "Helix", position: 1, durationMs: 120000, recordingId: "r1" },
                            { title: "Signal", artist: "Helix", position: 2, durationMs: 180000, recordingId: "r2" },
                            { title: "Interlude", artist: "Helix", position: 3, durationMs: 90000, recordingId: "r3" },
                            { title: "Outro", artist: "Helix", position: 4, durationMs: 150000, recordingId: "r4" },
                        ],
                    }),
                },
            }
        );

        const releaseId = Array.from(missingIndex.values())[0]?.releaseItemId;
        expect(releaseId).toBeTruthy();

        const response = await missingTracksRouteGet(
            new Request(`http://localhost/api/releases/${releaseId}/missing-tracks?homeMarket=RU`),
            { params: Promise.resolve({ id: releaseId! }) }
        );
        const body = await response.json();

        expect(response.status).toBe(200);
        expect(body.stats.matchedCount + body.stats.missingCount).toBe(body.stats.compareCount);
        expect(Boolean(body.evidence?.mbid || body.evidence?.reason)).toBe(true);
    });

    test("continues backfill when MusicBrainz is rate-limited and skips release with MB_RATE_LIMIT", async () => {
        missingIndex.set("rel_rate_1|RU", {
            releaseItemId: "rel_rate_1",
            homeMarket: "RU",
            computedAt: new Date("2026-03-11T10:00:00.000Z"),
            updatedAt: new Date("2026-03-11T10:00:00.000Z"),
            score: 0.9,
        });

        releases.set("rel_rate_1", {
            id: "rel_rate_1",
            title: "Rate Limited Release",
            artist: "Helix",
            coverUrl: null,
            release: new Date("2026-03-01T00:00:00.000Z"),
            createdAt: new Date("2026-03-01T00:00:00.000Z"),
            variants: [],
        });

        const result = await runTracklistMissingBackfill(
            {
                homeMarket: "RU",
                limit: 5,
                mode: "full",
                requestId: "e2e-rate-limit",
            },
            {
                now: () => new Date("2026-03-11T11:00:00.000Z"),
                yandexClient: {
                    searchAlbums: jest.fn().mockResolvedValue([]),
                    fetchAlbumTracklist: jest.fn().mockResolvedValue(null),
                },
                musicBrainzClient: {
                    searchReleases: jest.fn(async () => {
                        throw new Error("MUSICBRAINZ_SEARCH_FAILED_429");
                    }),
                    fetchReleaseTracklist: jest.fn().mockResolvedValue(null),
                },
            }
        );

        expect(result.processedReleases).toBe(1);
        expect(result.mbRateLimitedCount).toBeGreaterThan(0);
        expect(result.skippedReleases).toBeGreaterThan(0);
    });
});
