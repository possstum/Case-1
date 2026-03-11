import { logger } from "@/lib/observability/logger";
import { prisma } from "@/lib/prisma";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SNAPSHOT_KEEP = 2;
const DEFAULT_SNAPSHOT_MAX_AGE_DAYS = 60;
const DEFAULT_MB_CACHE_MAX_AGE_DAYS = 30;

type SnapshotRow = {
    id: string;
    releaseItemId: string;
    provider: string;
    market: string | null;
    hash: string;
    fetchedAt: Date;
};

export type MissingRuGcInput = {
    dryRun?: boolean;
    snapshotKeep?: number;
    snapshotMaxAgeDays?: number;
    mbCacheMaxAgeDays?: number;
    requestId?: string;
    now?: Date;
};

export type MissingRuGcResult = {
    snapshotsDeleted: number;
    snapshotsDeduped: number;
    mbCacheDeleted: number;
    durationMs: number;
};

function clampInt(input: number | undefined, fallback: number, min: number, max: number): number {
    if (!Number.isFinite(input)) {
        return fallback;
    }

    const normalized = Math.floor(input as number);
    return Math.max(min, Math.min(max, normalized));
}

function snapshotGroupKey(row: SnapshotRow): string {
    return `${row.releaseItemId}::${row.provider}::${row.market ?? "NULL"}`;
}

function buildSnapshotGcPlan(input: {
    snapshots: SnapshotRow[];
    snapshotKeep: number;
    snapshotMaxAgeDays: number;
    now: Date;
}): { dedupIds: string[]; retentionIds: string[] } {
    const dedupIds: string[] = [];
    const retentionIds: string[] = [];
    const groups = new Map<string, SnapshotRow[]>();

    for (const snapshot of input.snapshots) {
        const key = snapshotGroupKey(snapshot);
        const rows = groups.get(key);
        if (rows) {
            rows.push(snapshot);
        } else {
            groups.set(key, [snapshot]);
        }
    }

    const snapshotAgeCutoffMs = input.now.getTime() - (input.snapshotMaxAgeDays * DAY_MS);

    for (const rows of groups.values()) {
        const hashes = new Set<string>();
        const dedupedRows: SnapshotRow[] = [];

        for (const row of rows) {
            if (hashes.has(row.hash)) {
                dedupIds.push(row.id);
                continue;
            }

            hashes.add(row.hash);
            dedupedRows.push(row);
        }

        for (let index = 0; index < dedupedRows.length; index += 1) {
            const row = dedupedRows[index];
            const isPastKeepLimit = index >= input.snapshotKeep;
            const isPastMaxAge = row.fetchedAt.getTime() < snapshotAgeCutoffMs;

            if (isPastKeepLimit || isPastMaxAge) {
                retentionIds.push(row.id);
            }
        }
    }

    return { dedupIds, retentionIds };
}

async function deleteSnapshotRows(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;

    let deleted = 0;
    const chunkSize = 500;

    for (let index = 0; index < ids.length; index += chunkSize) {
        const chunk = ids.slice(index, index + chunkSize);
        const result = await prisma.releaseTracklistSnapshot.deleteMany({
            where: {
                id: {
                    in: chunk,
                },
            },
        });
        deleted += result.count;
    }

    return deleted;
}

function mbCacheWhere(input: { now: Date; mbCacheMaxAgeDays: number }) {
    const maxAgeCutoff = new Date(input.now.getTime() - (input.mbCacheMaxAgeDays * DAY_MS));

    return {
        OR: [
            {
                expiresAt: {
                    lt: input.now,
                },
            },
            {
                updatedAt: {
                    lt: maxAgeCutoff,
                },
            },
        ],
    };
}

function mbCacheModels(): {
    search: {
        count(args: unknown): Promise<number>;
        deleteMany(args: unknown): Promise<{ count: number }>;
    } | null;
    tracklist: {
        count(args: unknown): Promise<number>;
        deleteMany(args: unknown): Promise<{ count: number }>;
    } | null;
} {
    const prismaAny = prisma as unknown as Record<string, unknown>;
    const search = prismaAny.musicBrainzSearchCache;
    const tracklist = prismaAny.musicBrainzTracklistCache;

    const asCacheModel = (value: unknown): {
        count(args: unknown): Promise<number>;
        deleteMany(args: unknown): Promise<{ count: number }>;
    } | null => {
        if (!value || typeof value !== "object") return null;
        const candidate = value as {
            count?: unknown;
            deleteMany?: unknown;
        };
        if (typeof candidate.count !== "function" || typeof candidate.deleteMany !== "function") {
            return null;
        }
        return value as {
            count(args: unknown): Promise<number>;
            deleteMany(args: unknown): Promise<{ count: number }>;
        };
    };

    return {
        search: asCacheModel(search),
        tracklist: asCacheModel(tracklist),
    };
}

export async function runMissingRuGc(input: MissingRuGcInput = {}): Promise<MissingRuGcResult> {
    const startedAt = Date.now();
    const now = input.now ?? new Date();
    const dryRun = Boolean(input.dryRun);
    const snapshotKeep = clampInt(input.snapshotKeep, DEFAULT_SNAPSHOT_KEEP, 1, 5);
    const snapshotMaxAgeDays = clampInt(input.snapshotMaxAgeDays, DEFAULT_SNAPSHOT_MAX_AGE_DAYS, 1, 365);
    const mbCacheMaxAgeDays = clampInt(input.mbCacheMaxAgeDays, DEFAULT_MB_CACHE_MAX_AGE_DAYS, 1, 365);

    const snapshots = await prisma.releaseTracklistSnapshot.findMany({
        select: {
            id: true,
            releaseItemId: true,
            provider: true,
            market: true,
            hash: true,
            fetchedAt: true,
        },
        orderBy: [
            { releaseItemId: "asc" },
            { provider: "asc" },
            { market: "asc" },
            { fetchedAt: "desc" },
        ],
    });

    const snapshotPlan = buildSnapshotGcPlan({
        snapshots,
        snapshotKeep,
        snapshotMaxAgeDays,
        now,
    });

    const snapshotsDeduped = dryRun
        ? snapshotPlan.dedupIds.length
        : await deleteSnapshotRows(snapshotPlan.dedupIds);

    const snapshotsDeleted = dryRun
        ? snapshotPlan.retentionIds.length
        : await deleteSnapshotRows(snapshotPlan.retentionIds);

    const { search, tracklist } = mbCacheModels();
    const mbWhere = mbCacheWhere({ now, mbCacheMaxAgeDays });
    let mbCacheDeleted = 0;

    if (search) {
        if (dryRun) {
            mbCacheDeleted += await search.count({ where: mbWhere });
        } else {
            const result = await search.deleteMany({ where: mbWhere });
            mbCacheDeleted += result.count;
        }
    }

    if (tracklist) {
        if (dryRun) {
            mbCacheDeleted += await tracklist.count({ where: mbWhere });
        } else {
            const result = await tracklist.deleteMany({ where: mbWhere });
            mbCacheDeleted += result.count;
        }
    }

    const durationMs = Date.now() - startedAt;
    const metricTags = {
        dryRun: dryRun ? 1 : 0,
        snapshotKeep,
        snapshotMaxAgeDays,
        mbCacheMaxAgeDays,
    };

    logger.metric("gc_snapshots_deleted", snapshotsDeleted, metricTags);
    logger.metric("gc_snapshots_deduped", snapshotsDeduped, metricTags);
    logger.metric("gc_mb_cache_deleted", mbCacheDeleted, metricTags);
    logger.metric("gc_duration_ms", durationMs, metricTags);

    logger.info("Missing RU GC completed", {
        requestId: input.requestId,
        ...metricTags,
        snapshotsDeleted,
        snapshotsDeduped,
        mbCacheDeleted,
        durationMs,
    });

    return {
        snapshotsDeleted,
        snapshotsDeduped,
        mbCacheDeleted,
        durationMs,
    };
}

export const __missingRuGcInternals = {
    buildSnapshotGcPlan,
    mbCacheWhere,
};
