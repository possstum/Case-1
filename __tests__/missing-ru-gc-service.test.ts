/* eslint-disable @typescript-eslint/no-explicit-any */
type SnapshotRow = {
    id: string;
    releaseItemId: string;
    provider: "yandex_ru" | "musicbrainz";
    market: string | null;
    hash: string;
    fetchedAt: Date;
};

type MbCacheRow = {
    id: string;
    expiresAt: Date;
    updatedAt: Date;
};

const snapshots: SnapshotRow[] = [];
const searchCacheRows: MbCacheRow[] = [];
const tracklistCacheRows: MbCacheRow[] = [];

function matchesMbWhere(row: MbCacheRow, where: any): boolean {
    const expiresLt = where?.OR?.[0]?.expiresAt?.lt;
    const updatedLt = where?.OR?.[1]?.updatedAt?.lt;
    const expiresMatch = expiresLt instanceof Date && row.expiresAt < expiresLt;
    const updatedMatch = updatedLt instanceof Date && row.updatedAt < updatedLt;
    return expiresMatch || updatedMatch;
}

jest.mock("../lib/prisma", () => ({
    prisma: {
        releaseTracklistSnapshot: {
            findMany: jest.fn(async () => {
                return [...snapshots].sort((left, right) => {
                    if (left.releaseItemId !== right.releaseItemId) {
                        return left.releaseItemId.localeCompare(right.releaseItemId);
                    }
                    if (left.provider !== right.provider) {
                        return left.provider.localeCompare(right.provider);
                    }
                    if ((left.market ?? "") !== (right.market ?? "")) {
                        return (left.market ?? "").localeCompare(right.market ?? "");
                    }
                    return right.fetchedAt.getTime() - left.fetchedAt.getTime();
                });
            }),
            deleteMany: jest.fn(async (args: any) => {
                const ids = new Set<string>(args.where.id.in);
                const kept = snapshots.filter((row) => !ids.has(row.id));
                const count = snapshots.length - kept.length;
                snapshots.splice(0, snapshots.length, ...kept);
                return { count };
            }),
        },
        musicBrainzSearchCache: {
            count: jest.fn(async (args: any) => searchCacheRows.filter((row) => matchesMbWhere(row, args.where)).length),
            deleteMany: jest.fn(async (args: any) => {
                const kept = searchCacheRows.filter((row) => !matchesMbWhere(row, args.where));
                const count = searchCacheRows.length - kept.length;
                searchCacheRows.splice(0, searchCacheRows.length, ...kept);
                return { count };
            }),
        },
        musicBrainzTracklistCache: {
            count: jest.fn(async (args: any) => tracklistCacheRows.filter((row) => matchesMbWhere(row, args.where)).length),
            deleteMany: jest.fn(async (args: any) => {
                const kept = tracklistCacheRows.filter((row) => !matchesMbWhere(row, args.where));
                const count = tracklistCacheRows.length - kept.length;
                tracklistCacheRows.splice(0, tracklistCacheRows.length, ...kept);
                return { count };
            }),
        },
    },
}));

const loggerMetricMock = jest.fn();

jest.mock("../lib/observability/logger", () => ({
    logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        metric: (...args: unknown[]) => loggerMetricMock(...args),
    },
}));

import { runMissingRuGc } from "../lib/services/missingRuGcService";

describe("runMissingRuGc", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        snapshots.splice(0, snapshots.length);
        searchCacheRows.splice(0, searchCacheRows.length);
        tracklistCacheRows.splice(0, tracklistCacheRows.length);
    });

    test("dryRun predicts deletions but does not mutate snapshots", async () => {
        const now = new Date("2026-03-11T12:00:00.000Z");
        snapshots.push(
            {
                id: "dup_1",
                releaseItemId: "rel_dup",
                provider: "musicbrainz",
                market: null,
                hash: "same_hash",
                fetchedAt: new Date("2026-03-10T12:00:00.000Z"),
            },
            {
                id: "dup_2",
                releaseItemId: "rel_dup",
                provider: "musicbrainz",
                market: null,
                hash: "same_hash",
                fetchedAt: new Date("2026-03-09T12:00:00.000Z"),
            },
            {
                id: "dup_3",
                releaseItemId: "rel_dup",
                provider: "musicbrainz",
                market: null,
                hash: "same_hash",
                fetchedAt: new Date("2026-03-08T12:00:00.000Z"),
            }
        );

        searchCacheRows.push(
            {
                id: "mb_search_old",
                expiresAt: new Date("2026-02-01T00:00:00.000Z"),
                updatedAt: new Date("2026-02-15T00:00:00.000Z"),
            },
            {
                id: "mb_search_fresh",
                expiresAt: new Date("2026-03-20T00:00:00.000Z"),
                updatedAt: new Date("2026-03-10T00:00:00.000Z"),
            }
        );
        tracklistCacheRows.push({
            id: "mb_tracklist_stale",
            expiresAt: new Date("2026-03-30T00:00:00.000Z"),
            updatedAt: new Date("2026-01-31T00:00:00.000Z"),
        });

        const result = await runMissingRuGc({
            now,
            dryRun: true,
            snapshotKeep: 2,
            snapshotMaxAgeDays: 60,
            mbCacheMaxAgeDays: 30,
        });

        expect(result.snapshotsDeduped).toBe(2);
        expect(result.snapshotsDeleted).toBe(0);
        expect(result.mbCacheDeleted).toBe(2);
        expect(snapshots).toHaveLength(3);
        expect(searchCacheRows).toHaveLength(2);
        expect(tracklistCacheRows).toHaveLength(1);
        expect(loggerMetricMock).toHaveBeenCalledWith("gc_snapshots_deleted", 0, expect.any(Object));
        expect(loggerMetricMock).toHaveBeenCalledWith("gc_snapshots_deduped", 2, expect.any(Object));
        expect(loggerMetricMock).toHaveBeenCalledWith("gc_mb_cache_deleted", 2, expect.any(Object));
    });

    test("real run dedups identical hashes and keeps at most 2 newest distinct snapshots per key", async () => {
        const now = new Date("2026-03-11T12:00:00.000Z");
        snapshots.push(
            {
                id: "a_1",
                releaseItemId: "rel_same_hash",
                provider: "musicbrainz",
                market: null,
                hash: "hash_same",
                fetchedAt: new Date("2026-03-10T12:00:00.000Z"),
            },
            {
                id: "a_2",
                releaseItemId: "rel_same_hash",
                provider: "musicbrainz",
                market: null,
                hash: "hash_same",
                fetchedAt: new Date("2026-03-09T12:00:00.000Z"),
            },
            {
                id: "a_3",
                releaseItemId: "rel_same_hash",
                provider: "musicbrainz",
                market: null,
                hash: "hash_same",
                fetchedAt: new Date("2026-03-08T12:00:00.000Z"),
            },
            {
                id: "b_1",
                releaseItemId: "rel_distinct_hash",
                provider: "yandex_ru",
                market: "RU",
                hash: "hash_1",
                fetchedAt: new Date("2026-03-10T10:00:00.000Z"),
            },
            {
                id: "b_2",
                releaseItemId: "rel_distinct_hash",
                provider: "yandex_ru",
                market: "RU",
                hash: "hash_2",
                fetchedAt: new Date("2026-03-09T10:00:00.000Z"),
            },
            {
                id: "b_3",
                releaseItemId: "rel_distinct_hash",
                provider: "yandex_ru",
                market: "RU",
                hash: "hash_3",
                fetchedAt: new Date("2026-03-08T10:00:00.000Z"),
            }
        );

        searchCacheRows.push({
            id: "mb_search_expired",
            expiresAt: new Date("2026-03-01T00:00:00.000Z"),
            updatedAt: new Date("2026-03-01T00:00:00.000Z"),
        });
        tracklistCacheRows.push({
            id: "mb_tracklist_expired",
            expiresAt: new Date("2026-03-01T00:00:00.000Z"),
            updatedAt: new Date("2026-03-01T00:00:00.000Z"),
        });

        const result = await runMissingRuGc({
            now,
            dryRun: false,
            snapshotKeep: 2,
            snapshotMaxAgeDays: 60,
            mbCacheMaxAgeDays: 30,
        });

        expect(result.snapshotsDeduped).toBe(2);
        expect(result.snapshotsDeleted).toBe(1);
        expect(result.mbCacheDeleted).toBe(2);

        const sameHashRows = snapshots.filter((row) => row.releaseItemId === "rel_same_hash");
        const distinctHashRows = snapshots.filter((row) => row.releaseItemId === "rel_distinct_hash");
        expect(sameHashRows).toHaveLength(1);
        expect(distinctHashRows).toHaveLength(2);
    });
});
