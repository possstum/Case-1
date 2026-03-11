import { createHash } from "node:crypto";

import {
    fetchMusicBrainzReleaseTracklist,
    MusicBrainzClient,
    MusicBrainzReleaseCandidate,
    MusicBrainzReleaseTracklist,
    searchMusicBrainzReleases,
} from "@/lib/integrations/musicbrainz";
import { logger } from "@/lib/observability/logger";
import { prisma } from "@/lib/prisma";
import { redis } from "@/lib/redis";

type CacheLayer = "redis" | "db" | "network";
type CacheKind = "search" | "tracklist";

type CacheEnvelope<T> = {
    status: "ok" | "rate_limited" | "error";
    reason: string | null;
    payload: T;
    hash?: string | null;
};

export type MusicBrainzCacheCounters = {
    mbCacheHit: number;
    mbCacheMiss: number;
    mbRateLimitedCount: number;
};

export interface MusicBrainzCachedSearchResult {
    status: "ok" | "rate_limited" | "error";
    reason: string | null;
    candidates: MusicBrainzReleaseCandidate[];
    counters: MusicBrainzCacheCounters;
}

export interface MusicBrainzCachedTracklistResult {
    status: "ok" | "rate_limited" | "error";
    reason: string | null;
    tracklist: MusicBrainzReleaseTracklist | null;
    snapshotHash: string | null;
    counters: MusicBrainzCacheCounters;
}

const SEARCH_CACHE_KEY_PREFIX = "mb_search_cache_v1";
const TRACKLIST_CACHE_KEY_PREFIX = "mb_tracklist_cache_v1";

const DEFAULT_POSITIVE_TTL_DAYS = 14;
const DEFAULT_NEGATIVE_TTL_MINUTES = 20;
const DEFAULT_MIN_INTERVAL_MS = 1100;
const DEFAULT_MAX_CONCURRENCY = 1;
const DEFAULT_RETRY_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 400;

let activeRequests = 0;
const waitQueue: Array<() => void> = [];
let requestStartChain: Promise<void> = Promise.resolve();
let lastRequestStartedAt = 0;

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function clampInt(input: string | undefined, fallback: number, min: number, max: number): number {
    const parsed = Number(input);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function positiveTtlDays(): number {
    return clampInt(process.env.MUSICBRAINZ_CACHE_TTL_DAYS, DEFAULT_POSITIVE_TTL_DAYS, 7, 30);
}

function negativeTtlMinutes(): number {
    return clampInt(process.env.MUSICBRAINZ_NEGATIVE_CACHE_TTL_MINUTES, DEFAULT_NEGATIVE_TTL_MINUTES, 10, 30);
}

function maxConcurrency(): number {
    return clampInt(process.env.MUSICBRAINZ_MAX_CONCURRENCY, DEFAULT_MAX_CONCURRENCY, 1, 2);
}

function minIntervalMs(): number {
    return clampInt(process.env.MUSICBRAINZ_MIN_INTERVAL_MS, DEFAULT_MIN_INTERVAL_MS, 1000, 10_000);
}

function retryAttempts(): number {
    return clampInt(process.env.MUSICBRAINZ_RETRY_ATTEMPTS, DEFAULT_RETRY_ATTEMPTS, 1, 5);
}

function retryBaseDelayMs(): number {
    return clampInt(process.env.MUSICBRAINZ_RETRY_BASE_DELAY_MS, DEFAULT_RETRY_BASE_DELAY_MS, 100, 5000);
}

function normalizeLookupText(value: string): string {
    return value
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function emitCacheMetric(kind: "hit" | "miss", cacheKind: CacheKind, layer: CacheLayer): void {
    logger.metric(kind === "hit" ? "mb_cache_hit" : "mb_cache_miss", 1, {
        kind: cacheKind,
        layer,
    });
}

function emitRateLimitedMetric(cacheKind: CacheKind): void {
    logger.metric("mb_rate_limited_count", 1, {
        kind: cacheKind,
    });
}

function parseStatusFromError(error: unknown): number | null {
    if (!(error instanceof Error)) return null;

    const match = error.message.match(/_(\d{3})$/);
    if (!match) return null;

    const parsed = Number(match[1]);
    return Number.isFinite(parsed) ? parsed : null;
}

function isRetriableStatus(status: number | null): boolean {
    if (status === null) return true;
    if (status === 429) return true;
    return status >= 500 && status <= 599;
}

function makeSearchCacheKey(input: {
    title: string;
    artist: string;
    date?: string | null;
    trackCount?: number | null;
    limit?: number;
}): string {
    const payload = [
        normalizeLookupText(input.title),
        normalizeLookupText(input.artist),
        input.date?.slice(0, 10) ?? "",
        typeof input.trackCount === "number" ? String(input.trackCount) : "",
        String(Math.max(1, Math.min(20, Math.floor(input.limit ?? 8)))),
    ].join("|");

    return `${SEARCH_CACHE_KEY_PREFIX}:${createHash("sha256").update(payload).digest("hex")}`;
}

function makeTracklistCacheKey(mbid: string): string {
    return `${TRACKLIST_CACHE_KEY_PREFIX}:${mbid.trim().toLowerCase()}`;
}

function hashTracklistPayload(tracklist: MusicBrainzReleaseTracklist | null): string {
    return createHash("sha256")
        .update(JSON.stringify(tracklist ?? null))
        .digest("hex");
}

function nextExpiryDate(ttlSeconds: number): Date {
    return new Date(Date.now() + (ttlSeconds * 1000));
}

async function acquireConcurrencySlot(): Promise<void> {
    const cap = maxConcurrency();
    if (activeRequests < cap) {
        activeRequests += 1;
        return;
    }

    await new Promise<void>((resolve) => {
        waitQueue.push(() => {
            activeRequests += 1;
            resolve();
        });
    });
}

function releaseConcurrencySlot(): void {
    activeRequests = Math.max(0, activeRequests - 1);
    const next = waitQueue.shift();
    if (next) {
        next();
    }
}

async function waitForStartSlot(): Promise<void> {
    const delayPromise = requestStartChain.then(async () => {
        const elapsed = Date.now() - lastRequestStartedAt;
        const waitMs = Math.max(0, minIntervalMs() - elapsed);
        if (waitMs > 0) {
            await sleep(waitMs);
        }
        lastRequestStartedAt = Date.now();
    });

    requestStartChain = delayPromise.catch(() => undefined);
    await delayPromise;
}

async function runScheduledNetworkCall<T>(runner: () => Promise<T>): Promise<T> {
    await acquireConcurrencySlot();
    try {
        await waitForStartSlot();
        return await runner();
    } finally {
        releaseConcurrencySlot();
    }
}

function emptyCounters(): MusicBrainzCacheCounters {
    return {
        mbCacheHit: 0,
        mbCacheMiss: 0,
        mbRateLimitedCount: 0,
    };
}

async function readRedisCache<T>(cacheKey: string): Promise<CacheEnvelope<T> | null> {
    const raw = await redis.get(cacheKey);
    if (!raw) {
        return null;
    }

    try {
        return JSON.parse(raw) as CacheEnvelope<T>;
    } catch {
        return null;
    }
}

async function writeRedisCache<T>(cacheKey: string, payload: CacheEnvelope<T>, ttlSeconds: number): Promise<void> {
    await redis.setex(cacheKey, ttlSeconds, JSON.stringify(payload));
}

type DbSearchCacheRow = {
    expiresAt: Date;
    payloadJson: unknown;
    isNegative: boolean;
    reason: string | null;
};

type DbTracklistCacheRow = {
    expiresAt: Date;
    payloadJson: unknown;
    isNegative: boolean;
    reason: string | null;
    snapshotHash: string | null;
};

type DbSearchCacheModel = {
    findUnique(args: unknown): Promise<DbSearchCacheRow | null>;
    upsert(args: unknown): Promise<unknown>;
    delete(args: unknown): Promise<unknown>;
};

type DbTracklistCacheModel = {
    findUnique(args: unknown): Promise<DbTracklistCacheRow | null>;
    upsert(args: unknown): Promise<unknown>;
    delete(args: unknown): Promise<unknown>;
};

function dbModels(): {
    search: DbSearchCacheModel | null;
    tracklist: DbTracklistCacheModel | null;
} {
    const prismaAny = prisma as unknown as Record<string, unknown>;
    const toModel = <TModel extends { findUnique(args: unknown): Promise<unknown>; upsert(args: unknown): Promise<unknown>; delete(args: unknown): Promise<unknown> }>(
        value: unknown
    ): TModel | null => {
        if (!value || typeof value !== "object") return null;
        const candidate = value as {
            findUnique?: unknown;
            upsert?: unknown;
            delete?: unknown;
        };
        if (
            typeof candidate.findUnique !== "function"
            || typeof candidate.upsert !== "function"
            || typeof candidate.delete !== "function"
        ) {
            return null;
        }
        return value as TModel;
    };

    return {
        search: toModel<DbSearchCacheModel>(prismaAny.musicBrainzSearchCache),
        tracklist: toModel<DbTracklistCacheModel>(prismaAny.musicBrainzTracklistCache),
    };
}

async function readDbSearchCache(cacheKey: string): Promise<CacheEnvelope<MusicBrainzReleaseCandidate[]> | null> {
    const { search } = dbModels();
    if (!search) return null;

    const row = await search.findUnique({ where: { cacheKey } }).catch(() => null);
    if (!row) return null;

    if (!(row.expiresAt instanceof Date) || row.expiresAt.getTime() <= Date.now()) {
        await search.delete({ where: { cacheKey } }).catch(() => undefined);
        return null;
    }

    if (!row.payloadJson || typeof row.payloadJson !== "object") return null;

    return {
        status: row.isNegative ? (row.reason === "MB_RATE_LIMIT" ? "rate_limited" : "error") : "ok",
        reason: row.reason ?? null,
        payload: row.payloadJson as MusicBrainzReleaseCandidate[],
    };
}

async function writeDbSearchCache(input: {
    cacheKey: string;
    title: string;
    artist: string;
    date?: string | null;
    trackCount?: number | null;
    envelope: CacheEnvelope<MusicBrainzReleaseCandidate[]>;
    ttlSeconds: number;
}): Promise<void> {
    const { search } = dbModels();
    if (!search) return;

    await search.upsert({
        where: { cacheKey: input.cacheKey },
        update: {
            title: input.title,
            artist: input.artist,
            date: input.date?.slice(0, 10) ?? null,
            trackCount: typeof input.trackCount === "number" ? Math.floor(input.trackCount) : null,
            payloadJson: input.envelope.payload,
            isNegative: input.envelope.status !== "ok",
            reason: input.envelope.reason,
            expiresAt: nextExpiryDate(input.ttlSeconds),
        },
        create: {
            cacheKey: input.cacheKey,
            title: input.title,
            artist: input.artist,
            date: input.date?.slice(0, 10) ?? null,
            trackCount: typeof input.trackCount === "number" ? Math.floor(input.trackCount) : null,
            payloadJson: input.envelope.payload,
            isNegative: input.envelope.status !== "ok",
            reason: input.envelope.reason,
            expiresAt: nextExpiryDate(input.ttlSeconds),
        },
    }).catch(() => undefined);
}

async function readDbTracklistCache(mbid: string): Promise<CacheEnvelope<MusicBrainzReleaseTracklist | null> | null> {
    const { tracklist } = dbModels();
    if (!tracklist) return null;

    const row = await tracklist.findUnique({ where: { mbid } }).catch(() => null);
    if (!row) return null;

    if (!(row.expiresAt instanceof Date) || row.expiresAt.getTime() <= Date.now()) {
        await tracklist.delete({ where: { mbid } }).catch(() => undefined);
        return null;
    }

    return {
        status: row.isNegative ? (row.reason === "MB_RATE_LIMIT" ? "rate_limited" : "error") : "ok",
        reason: row.reason ?? null,
        payload: (row.payloadJson ?? null) as MusicBrainzReleaseTracklist | null,
        hash: typeof row.snapshotHash === "string" ? row.snapshotHash : null,
    };
}

async function writeDbTracklistCache(input: {
    mbid: string;
    envelope: CacheEnvelope<MusicBrainzReleaseTracklist | null>;
    ttlSeconds: number;
}): Promise<void> {
    const { tracklist } = dbModels();
    if (!tracklist) return;

    await tracklist.upsert({
        where: { mbid: input.mbid },
        update: {
            payloadJson: input.envelope.payload,
            snapshotHash: input.envelope.hash ?? hashTracklistPayload(input.envelope.payload),
            isNegative: input.envelope.status !== "ok",
            reason: input.envelope.reason,
            expiresAt: nextExpiryDate(input.ttlSeconds),
        },
        create: {
            mbid: input.mbid,
            payloadJson: input.envelope.payload,
            snapshotHash: input.envelope.hash ?? hashTracklistPayload(input.envelope.payload),
            isNegative: input.envelope.status !== "ok",
            reason: input.envelope.reason,
            expiresAt: nextExpiryDate(input.ttlSeconds),
        },
    }).catch(() => undefined);
}

async function runWithRetry<T>(
    kind: CacheKind,
    runner: () => Promise<T>
): Promise<{ status: "ok"; value: T } | { status: "rate_limited" | "error"; reason: string }> {
    const attempts = retryAttempts();
    const baseDelay = retryBaseDelayMs();

    for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
            const value = await runScheduledNetworkCall(runner);
            return {
                status: "ok",
                value,
            };
        } catch (error) {
            const status = parseStatusFromError(error);
            const retriable = isRetriableStatus(status);
            const lastAttempt = attempt >= attempts - 1;

            if (!retriable || lastAttempt) {
                if (retriable || status === 429) {
                    emitRateLimitedMetric(kind);
                    return {
                        status: "rate_limited",
                        reason: "MB_RATE_LIMIT",
                    };
                }

                return {
                    status: "error",
                    reason: error instanceof Error ? error.message : "MUSICBRAINZ_UNKNOWN_ERROR",
                };
            }

            const waitMs = baseDelay * (2 ** attempt);
            await sleep(waitMs);
        }
    }

    emitRateLimitedMetric(kind);
    return {
        status: "rate_limited",
        reason: "MB_RATE_LIMIT",
    };
}

export async function searchMusicBrainzWithCache(input: {
    title: string;
    artist: string;
    date?: string | null;
    trackCount?: number | null;
    limit?: number;
    client?: Pick<MusicBrainzClient, "searchReleases">;
}): Promise<MusicBrainzCachedSearchResult> {
    const cacheKey = makeSearchCacheKey(input);
    const counters = emptyCounters();

    const redisHit = await readRedisCache<MusicBrainzReleaseCandidate[]>(cacheKey);
    if (redisHit) {
        emitCacheMetric("hit", "search", "redis");
        counters.mbCacheHit += 1;

        return {
            status: redisHit.status,
            reason: redisHit.reason,
            candidates: redisHit.payload,
            counters,
        };
    }

    emitCacheMetric("miss", "search", "redis");
    counters.mbCacheMiss += 1;

    const dbHit = await readDbSearchCache(cacheKey);
    if (dbHit) {
        emitCacheMetric("hit", "search", "db");
        counters.mbCacheHit += 1;

        const ttlSeconds = dbHit.status === "ok"
            ? positiveTtlDays() * 24 * 60 * 60
            : negativeTtlMinutes() * 60;
        await writeRedisCache(cacheKey, dbHit, ttlSeconds);

        return {
            status: dbHit.status,
            reason: dbHit.reason,
            candidates: dbHit.payload,
            counters,
        };
    }

    emitCacheMetric("miss", "search", "db");
    emitCacheMetric("miss", "search", "network");
    counters.mbCacheMiss += 2;

    const network = await runWithRetry("search", () => (
        input.client
            ? input.client.searchReleases({
                title: input.title,
                artist: input.artist,
                date: input.date,
                trackCount: input.trackCount,
                limit: input.limit,
            })
            : searchMusicBrainzReleases(input)
    ));
    if (network.status === "ok") {
        const envelope: CacheEnvelope<MusicBrainzReleaseCandidate[]> = {
            status: "ok",
            reason: null,
            payload: network.value,
        };

        const ttlSeconds = positiveTtlDays() * 24 * 60 * 60;
        await Promise.all([
            writeRedisCache(cacheKey, envelope, ttlSeconds),
            writeDbSearchCache({
                cacheKey,
                title: input.title,
                artist: input.artist,
                date: input.date,
                trackCount: input.trackCount,
                envelope,
                ttlSeconds,
            }),
        ]);

        return {
            status: "ok",
            reason: null,
            candidates: network.value,
            counters,
        };
    }

    const negativeEnvelope: CacheEnvelope<MusicBrainzReleaseCandidate[]> = {
        status: network.status,
        reason: network.reason,
        payload: [],
    };

    const negativeTtlSeconds = negativeTtlMinutes() * 60;
    await Promise.all([
        writeRedisCache(cacheKey, negativeEnvelope, negativeTtlSeconds),
        writeDbSearchCache({
            cacheKey,
            title: input.title,
            artist: input.artist,
            date: input.date,
            trackCount: input.trackCount,
            envelope: negativeEnvelope,
            ttlSeconds: negativeTtlSeconds,
        }),
    ]);

    if (network.status === "rate_limited") {
        counters.mbRateLimitedCount += 1;
    }

    return {
        status: network.status,
        reason: network.reason,
        candidates: [],
        counters,
    };
}

export async function fetchMusicBrainzTracklistWithCache(
    mbid: string,
    options: {
        client?: Pick<MusicBrainzClient, "fetchReleaseTracklist">;
    } = {}
): Promise<MusicBrainzCachedTracklistResult> {
    const normalizedMbid = mbid.trim();
    const cacheKey = makeTracklistCacheKey(normalizedMbid);
    const counters = emptyCounters();

    const redisHit = await readRedisCache<MusicBrainzReleaseTracklist | null>(cacheKey);
    if (redisHit) {
        emitCacheMetric("hit", "tracklist", "redis");
        counters.mbCacheHit += 1;

        return {
            status: redisHit.status,
            reason: redisHit.reason,
            tracklist: redisHit.payload,
            snapshotHash: redisHit.hash ?? hashTracklistPayload(redisHit.payload),
            counters,
        };
    }

    emitCacheMetric("miss", "tracklist", "redis");
    counters.mbCacheMiss += 1;

    const dbHit = await readDbTracklistCache(normalizedMbid);
    if (dbHit) {
        emitCacheMetric("hit", "tracklist", "db");
        counters.mbCacheHit += 1;

        const ttlSeconds = dbHit.status === "ok"
            ? positiveTtlDays() * 24 * 60 * 60
            : negativeTtlMinutes() * 60;
        await writeRedisCache(cacheKey, dbHit, ttlSeconds);

        return {
            status: dbHit.status,
            reason: dbHit.reason,
            tracklist: dbHit.payload,
            snapshotHash: dbHit.hash ?? hashTracklistPayload(dbHit.payload),
            counters,
        };
    }

    emitCacheMetric("miss", "tracklist", "db");
    emitCacheMetric("miss", "tracklist", "network");
    counters.mbCacheMiss += 2;

    const network = await runWithRetry("tracklist", () => (
        options.client
            ? options.client.fetchReleaseTracklist(normalizedMbid)
            : fetchMusicBrainzReleaseTracklist(normalizedMbid)
    ));
    if (network.status === "ok") {
        const envelope: CacheEnvelope<MusicBrainzReleaseTracklist | null> = {
            status: "ok",
            reason: null,
            payload: network.value,
            hash: hashTracklistPayload(network.value),
        };

        const ttlSeconds = positiveTtlDays() * 24 * 60 * 60;
        await Promise.all([
            writeRedisCache(cacheKey, envelope, ttlSeconds),
            writeDbTracklistCache({
                mbid: normalizedMbid,
                envelope,
                ttlSeconds,
            }),
        ]);

        return {
            status: "ok",
            reason: null,
            tracklist: network.value,
            snapshotHash: envelope.hash ?? null,
            counters,
        };
    }

    const negativeEnvelope: CacheEnvelope<MusicBrainzReleaseTracklist | null> = {
        status: network.status,
        reason: network.reason,
        payload: null,
        hash: null,
    };

    const negativeTtlSeconds = negativeTtlMinutes() * 60;
    await Promise.all([
        writeRedisCache(cacheKey, negativeEnvelope, negativeTtlSeconds),
        writeDbTracklistCache({
            mbid: normalizedMbid,
            envelope: negativeEnvelope,
            ttlSeconds: negativeTtlSeconds,
        }),
    ]);

    if (network.status === "rate_limited") {
        counters.mbRateLimitedCount += 1;
    }

    return {
        status: network.status,
        reason: network.reason,
        tracklist: null,
        snapshotHash: null,
        counters,
    };
}
