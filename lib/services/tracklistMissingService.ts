import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";

import {
    MusicBrainzClient,
    musicBrainzClient,
    MusicBrainzReleaseCandidate,
} from "@/lib/integrations/musicbrainz";
import {
    fetchAlbumTracklist,
    searchAlbums,
    YandexAlbumCandidate,
    YandexAlbumTracklist,
} from "@/lib/integrations/yandex";
import { logger } from "@/lib/observability/logger";
import { prisma } from "@/lib/prisma";
import { redis } from "@/lib/redis";
import { fuzzyScore } from "@/lib/search/text";
import {
    fetchMusicBrainzTracklistWithCache,
    MusicBrainzCacheCounters,
    searchMusicBrainzWithCache,
} from "@/lib/services/musicBrainzCacheService";

export type TracklistSnapshotProvider = "yandex_ru" | "musicbrainz";
export type TracklistSnapshotStatus = "READY" | "UNKNOWN" | "NOT_SUPPORTED";
export type MissingTrackReason = "NO_TITLE_MATCH" | "ARTIST_MISMATCH" | "DURATION_MISMATCH" | "MATCH_CONFLICT";

export interface TracklistTrack {
    title: string;
    artist?: string | null;
    position?: number | null;
    durationMs?: number | null;
}

export interface MissingTrackItem {
    title: string;
    artist?: string | null;
    position?: number | null;
    durationMs?: number | null;
    reason: MissingTrackReason;
}

export interface TracklistMatchThresholds {
    titleMinScore: number;
    artistMinScore: number;
    durationToleranceMs: number;
}

export interface TracklistMatchStats {
    homeCount: number;
    compareCount: number;
    matchedCount: number;
    missingCount: number;
}

export interface TracklistDiffResult {
    missingTracks: MissingTrackItem[];
    stats: TracklistMatchStats;
    thresholds: TracklistMatchThresholds;
}

export interface TracklistSnapshotPayload {
    status: TracklistSnapshotStatus;
    reason?: string | null;
    tracks?: TracklistTrack[];
    mbid?: string;
    albumId?: string;
    metadata?: Record<string, unknown>;
}

export interface ReleaseTracklistResponse {
    releaseId: string;
    source: TracklistSnapshotProvider;
    market: string | null;
    fetchedAt: string;
    hash: string;
    status: TracklistSnapshotStatus;
    tracklist: TracklistTrack[];
    payload: TracklistSnapshotPayload;
}

export interface MissingTracksResponse {
    releaseId: string;
    homeMarket: string;
    compareSource: "musicbrainz";
    missingTracks: MissingTrackItem[];
    stats: TracklistMatchStats;
    evidence: {
        thresholds: TracklistMatchThresholds;
        computedAt: string;
        reason?: string | null;
        mbid?: string | null;
    };
}

export interface TracklistBackfillResult {
    homeMarket: string;
    mode: TracklistBackfillMode;
    limit: number;
    cursor: TracklistBackfillCursor | null;
    processedReleases: number;
    tracklistSnapshotsFetched: number;
    missingTracksComputed: number;
    mbCacheHit: number;
    mbCacheMiss: number;
    mbRateLimitedCount: number;
    yandexTracklistFetchFailCount: number;
    missingTracksNotSupportedCount: number;
    skippedReleases: number;
    durationMs: number;
}

export interface YandexTracklistClient {
    searchAlbums(query: string, limit?: number): Promise<YandexAlbumCandidate[]>;
    fetchAlbumTracklist(albumId: string): Promise<YandexAlbumTracklist | null>;
}

export type TracklistBackfillMode = "full" | "tracklist_refresh_only" | "tracklist_compute_only";

export type TracklistBackfillCursor = {
    computedAt: string;
    updatedAt: string;
    releaseItemId: string;
};

export interface TracklistMissingDeps {
    yandexClient: YandexTracklistClient;
    musicBrainzClient: MusicBrainzClient;
    now(): Date;
}

const TRACKLIST_PROVIDER_HOME: TracklistSnapshotProvider = "yandex_ru";
const TRACKLIST_PROVIDER_COMPARE: TracklistSnapshotProvider = "musicbrainz";
const TRACKLIST_COMPARE_SOURCE = "musicbrainz" as const;
const DEFAULT_TRACKLIST_MARKET = "RU";
const TRACKLIST_SNAPSHOT_FRESH_MS = 24 * 60 * 60 * 1000;
const TRACKLIST_CURSOR_KEY_PREFIX = "missing_ru_tracklist_backfill_cursor";

export const DEFAULT_TRACKLIST_MATCH_THRESHOLDS: TracklistMatchThresholds = {
    titleMinScore: 82,
    artistMinScore: 74,
    durationToleranceMs: 3000,
};

const defaultDeps: TracklistMissingDeps = {
    yandexClient: {
        searchAlbums,
        fetchAlbumTracklist,
    },
    musicBrainzClient,
    now: () => new Date(),
};

function normalizeMarketCode(value: string | undefined, fallback: string): string {
    const normalized = value?.trim().toUpperCase();
    if (!normalized || normalized.length !== 2) return fallback;
    return normalized;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stableStringify(value: unknown): string {
    if (value === null || typeof value !== "object") {
        return JSON.stringify(value);
    }

    if (Array.isArray(value)) {
        return `[${value.map((item) => stableStringify(item)).join(",")}]`;
    }

    const entries = Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`);

    return `{${entries.join(",")}}`;
}

function hashPayload(payload: TracklistSnapshotPayload): string {
    return createHash("sha256")
        .update(stableStringify(payload))
        .digest("hex");
}

function normalizeTrackArray(raw: unknown): TracklistTrack[] {
    if (!Array.isArray(raw)) return [];
    const tracks: TracklistTrack[] = [];
    for (const item of raw) {
        if (!isRecord(item)) continue;
        const title = typeof item.title === "string" ? item.title.trim() : "";
        if (!title) continue;

        tracks.push({
            title,
            artist: typeof item.artist === "string" ? item.artist : null,
            position: typeof item.position === "number" && Number.isFinite(item.position)
                ? Math.floor(item.position)
                : null,
            durationMs: typeof item.durationMs === "number" && Number.isFinite(item.durationMs)
                ? Math.floor(item.durationMs)
                : null,
        });
    }

    return tracks;
}

function parseSnapshotPayload(payload: Prisma.JsonValue | null): TracklistSnapshotPayload {
    if (!payload || !isRecord(payload)) {
        return {
            status: "UNKNOWN",
            reason: "SNAPSHOT_PAYLOAD_MISSING",
            tracks: [],
        };
    }

    const status = payload.status === "READY" || payload.status === "UNKNOWN" || payload.status === "NOT_SUPPORTED"
        ? payload.status
        : "UNKNOWN";

    return {
        status,
        reason: typeof payload.reason === "string" ? payload.reason : null,
        tracks: normalizeTrackArray(payload.tracks),
        mbid: typeof payload.mbid === "string" ? payload.mbid : undefined,
        albumId: typeof payload.albumId === "string" ? payload.albumId : undefined,
        metadata: isRecord(payload.metadata) ? payload.metadata : undefined,
    };
}

function parseMissingTracksJson(value: Prisma.JsonValue): MissingTrackItem[] {
    if (!Array.isArray(value)) return [];
    const missingTracks: MissingTrackItem[] = [];

    for (const item of value) {
        if (!isRecord(item)) continue;
        const title = typeof item.title === "string" ? item.title.trim() : "";
        if (!title) continue;

        const reason = item.reason === "NO_TITLE_MATCH"
            || item.reason === "ARTIST_MISMATCH"
            || item.reason === "DURATION_MISMATCH"
            || item.reason === "MATCH_CONFLICT"
            ? item.reason
            : "NO_TITLE_MATCH";

        missingTracks.push({
            title,
            artist: typeof item.artist === "string" ? item.artist : null,
            position: typeof item.position === "number" && Number.isFinite(item.position)
                ? Math.floor(item.position)
                : null,
            durationMs: typeof item.durationMs === "number" && Number.isFinite(item.durationMs)
                ? Math.floor(item.durationMs)
                : null,
            reason,
        });
    }

    return missingTracks;
}

function parseStats(value: unknown): TracklistMatchStats {
    if (!isRecord(value)) {
        return {
            homeCount: 0,
            compareCount: 0,
            matchedCount: 0,
            missingCount: 0,
        };
    }

    return {
        homeCount: typeof value.homeCount === "number" && Number.isFinite(value.homeCount) ? Math.floor(value.homeCount) : 0,
        compareCount: typeof value.compareCount === "number" && Number.isFinite(value.compareCount) ? Math.floor(value.compareCount) : 0,
        matchedCount: typeof value.matchedCount === "number" && Number.isFinite(value.matchedCount) ? Math.floor(value.matchedCount) : 0,
        missingCount: typeof value.missingCount === "number" && Number.isFinite(value.missingCount) ? Math.floor(value.missingCount) : 0,
    };
}

function parseThresholds(value: unknown): TracklistMatchThresholds {
    if (!isRecord(value)) {
        return DEFAULT_TRACKLIST_MATCH_THRESHOLDS;
    }

    const titleMinScore = typeof value.titleMinScore === "number" && Number.isFinite(value.titleMinScore)
        ? value.titleMinScore
        : DEFAULT_TRACKLIST_MATCH_THRESHOLDS.titleMinScore;
    const artistMinScore = typeof value.artistMinScore === "number" && Number.isFinite(value.artistMinScore)
        ? value.artistMinScore
        : DEFAULT_TRACKLIST_MATCH_THRESHOLDS.artistMinScore;
    const durationToleranceMs = typeof value.durationToleranceMs === "number" && Number.isFinite(value.durationToleranceMs)
        ? Math.floor(value.durationToleranceMs)
        : DEFAULT_TRACKLIST_MATCH_THRESHOLDS.durationToleranceMs;

    return {
        titleMinScore,
        artistMinScore,
        durationToleranceMs,
    };
}

function hasDurationMismatch(compareTrack: TracklistTrack, homeTrack: TracklistTrack, toleranceMs: number): boolean {
    if (
        typeof compareTrack.durationMs !== "number"
        || !Number.isFinite(compareTrack.durationMs)
        || typeof homeTrack.durationMs !== "number"
        || !Number.isFinite(homeTrack.durationMs)
    ) {
        return false;
    }

    return Math.abs(compareTrack.durationMs - homeTrack.durationMs) > toleranceMs;
}

function hasArtistMismatch(compareTrack: TracklistTrack, homeTrack: TracklistTrack, artistMinScore: number): boolean {
    if (!compareTrack.artist || !homeTrack.artist) return false;
    return fuzzyScore(compareTrack.artist, homeTrack.artist) < artistMinScore;
}

function findMissingReason(
    compareTrack: TracklistTrack,
    homeTracks: TracklistTrack[],
    thresholds: TracklistMatchThresholds
): MissingTrackReason {
    let hasTitleMatchCandidate = false;
    let foundArtistMismatch = false;
    let foundDurationMismatch = false;

    for (const homeTrack of homeTracks) {
        const titleScore = fuzzyScore(compareTrack.title, homeTrack.title);
        if (titleScore < thresholds.titleMinScore) continue;

        hasTitleMatchCandidate = true;

        if (hasArtistMismatch(compareTrack, homeTrack, thresholds.artistMinScore)) {
            foundArtistMismatch = true;
            continue;
        }

        if (hasDurationMismatch(compareTrack, homeTrack, thresholds.durationToleranceMs)) {
            foundDurationMismatch = true;
            continue;
        }
    }

    if (foundDurationMismatch) return "DURATION_MISMATCH";
    if (foundArtistMismatch) return "ARTIST_MISMATCH";
    if (hasTitleMatchCandidate) return "MATCH_CONFLICT";
    return "NO_TITLE_MATCH";
}

export function computeTracklistDiff(input: {
    homeTracks: TracklistTrack[];
    compareTracks: TracklistTrack[];
    thresholds?: Partial<TracklistMatchThresholds>;
}): TracklistDiffResult {
    const thresholds: TracklistMatchThresholds = {
        ...DEFAULT_TRACKLIST_MATCH_THRESHOLDS,
        ...(input.thresholds ?? {}),
    };

    const homeTracks = input.homeTracks ?? [];
    const compareTracks = input.compareTracks ?? [];
    const usedHomeIndices = new Set<number>();
    const missingTracks: MissingTrackItem[] = [];
    let matchedCount = 0;

    for (const compareTrack of compareTracks) {
        let bestMatchIndex = -1;
        let bestMatchScore = -1;

        for (let index = 0; index < homeTracks.length; index++) {
            if (usedHomeIndices.has(index)) continue;

            const homeTrack = homeTracks[index];
            const titleScore = fuzzyScore(compareTrack.title, homeTrack.title);
            if (titleScore < thresholds.titleMinScore) continue;

            if (hasArtistMismatch(compareTrack, homeTrack, thresholds.artistMinScore)) continue;
            if (hasDurationMismatch(compareTrack, homeTrack, thresholds.durationToleranceMs)) continue;

            const artistScore = compareTrack.artist && homeTrack.artist
                ? fuzzyScore(compareTrack.artist, homeTrack.artist)
                : 100;
            const score = (titleScore * 0.8) + (artistScore * 0.2);

            if (score > bestMatchScore) {
                bestMatchScore = score;
                bestMatchIndex = index;
            }
        }

        if (bestMatchIndex >= 0) {
            usedHomeIndices.add(bestMatchIndex);
            matchedCount += 1;
            continue;
        }

        missingTracks.push({
            title: compareTrack.title,
            artist: compareTrack.artist ?? null,
            position: compareTrack.position ?? null,
            durationMs: compareTrack.durationMs ?? null,
            reason: findMissingReason(compareTrack, homeTracks, thresholds),
        });
    }

    return {
        missingTracks,
        thresholds,
        stats: {
            homeCount: homeTracks.length,
            compareCount: compareTracks.length,
            matchedCount,
            missingCount: missingTracks.length,
        },
    };
}

function mergeCounters(base: MusicBrainzCacheCounters, delta: MusicBrainzCacheCounters): MusicBrainzCacheCounters {
    return {
        mbCacheHit: base.mbCacheHit + delta.mbCacheHit,
        mbCacheMiss: base.mbCacheMiss + delta.mbCacheMiss,
        mbRateLimitedCount: base.mbRateLimitedCount + delta.mbRateLimitedCount,
    };
}

function emptyCounters(): MusicBrainzCacheCounters {
    return {
        mbCacheHit: 0,
        mbCacheMiss: 0,
        mbRateLimitedCount: 0,
    };
}

function isTracklistNotSupportedReason(reason: string | null | undefined): boolean {
    if (!reason) return false;
    return reason.includes("NOT_SUPPORTED");
}

function tracklistCursorKey(homeMarket: string, mode: TracklistBackfillMode): string {
    return `${TRACKLIST_CURSOR_KEY_PREFIX}:${homeMarket}:${mode}`;
}

function parseBackfillCursor(raw: string | null): TracklistBackfillCursor | null {
    if (!raw) return null;

    try {
        const parsed = JSON.parse(raw) as Partial<TracklistBackfillCursor>;
        if (
            typeof parsed.computedAt === "string"
            && typeof parsed.updatedAt === "string"
            && typeof parsed.releaseItemId === "string"
        ) {
            return {
                computedAt: parsed.computedAt,
                updatedAt: parsed.updatedAt,
                releaseItemId: parsed.releaseItemId,
            };
        }
    } catch {
        return null;
    }

    return null;
}

function buildCursorFromRow(row: {
    computedAt: Date;
    updatedAt: Date;
    releaseItemId: string;
}): TracklistBackfillCursor {
    return {
        computedAt: row.computedAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        releaseItemId: row.releaseItemId,
    };
}

function buildMissingInMarketWhere(input: {
    homeMarket: string;
    cursor: TracklistBackfillCursor | null;
}): Prisma.MissingInMarketWhereInput {
    if (!input.cursor) {
        return {
            homeMarket: input.homeMarket,
        };
    }

    const computedAt = new Date(input.cursor.computedAt);
    const updatedAt = new Date(input.cursor.updatedAt);
    if (Number.isNaN(computedAt.getTime()) || Number.isNaN(updatedAt.getTime())) {
        return {
            homeMarket: input.homeMarket,
        };
    }

    return {
        homeMarket: input.homeMarket,
        OR: [
            {
                computedAt: {
                    lt: computedAt,
                },
            },
            {
                computedAt,
                updatedAt: {
                    lt: updatedAt,
                },
            },
            {
                computedAt,
                updatedAt,
                releaseItemId: {
                    gt: input.cursor.releaseItemId,
                },
            },
        ],
    };
}

async function getLatestSnapshot(input: {
    releaseItemId: string;
    provider: TracklistSnapshotProvider;
    market: string | null;
}) {
    return prisma.releaseTracklistSnapshot.findFirst({
        where: {
            releaseItemId: input.releaseItemId,
            provider: input.provider,
            market: input.market,
        },
        orderBy: {
            fetchedAt: "desc",
        },
    });
}

async function saveSnapshot(input: {
    releaseItemId: string;
    provider: TracklistSnapshotProvider;
    market: string | null;
    payload: TracklistSnapshotPayload;
    now: Date;
}) {
    const payloadJson = JSON.parse(JSON.stringify(input.payload)) as Prisma.InputJsonValue;
    const hash = hashPayload(input.payload);

    const latest = await getLatestSnapshot({
        releaseItemId: input.releaseItemId,
        provider: input.provider,
        market: input.market,
    });

    if (latest && latest.hash === hash) {
        return prisma.releaseTracklistSnapshot.update({
            where: { id: latest.id },
            data: {
                fetchedAt: input.now,
                payloadJson,
                hash,
            },
        });
    }

    return prisma.releaseTracklistSnapshot.create({
        data: {
            id: crypto.randomUUID(),
            releaseItemId: input.releaseItemId,
            provider: input.provider,
            market: input.market,
            payloadJson,
            hash,
            fetchedAt: input.now,
        },
    });
}

function releaseYear(releaseDate: Date | null): number | null {
    if (!releaseDate) return null;
    return releaseDate.getUTCFullYear();
}

function chooseBestYandexAlbumCandidate(
    release: { title: string; artist: string; releaseDate: Date | null },
    candidates: YandexAlbumCandidate[]
): YandexAlbumCandidate | null {
    const targetYear = releaseYear(release.releaseDate);
    const ranked = candidates
        .map((candidate) => {
            const titleScore = fuzzyScore(release.title, candidate.title);
            const artistScore = fuzzyScore(release.artist, candidate.artist);
            const yearPenalty = targetYear && candidate.year
                ? Math.min(20, Math.abs(candidate.year - targetYear) * 4)
                : 0;
            const combined = (titleScore * 0.72) + (artistScore * 0.28) - yearPenalty;
            return {
                candidate,
                combined,
            };
        })
        .sort((left, right) => right.combined - left.combined);

    if (ranked.length === 0) return null;
    if (ranked[0].combined < 72) return null;
    return ranked[0].candidate;
}

function chooseBestMusicBrainzCandidate(
    release: { title: string; artist: string; releaseDate: Date | null },
    candidates: MusicBrainzReleaseCandidate[]
): MusicBrainzReleaseCandidate | null {
    const targetYear = releaseYear(release.releaseDate);
    const ranked = candidates
        .map((candidate) => {
            const titleScore = fuzzyScore(release.title, candidate.title);
            const artistScore = fuzzyScore(release.artist, candidate.artist);
            const candidateYear = candidate.date ? Number(candidate.date.slice(0, 4)) : null;
            const yearPenalty = targetYear && candidateYear && Number.isFinite(candidateYear)
                ? Math.min(20, Math.abs(candidateYear - targetYear) * 4)
                : 0;
            const combined = (titleScore * 0.74) + (artistScore * 0.26) - yearPenalty;
            return {
                candidate,
                combined,
            };
        })
        .sort((left, right) => right.combined - left.combined);

    if (ranked.length === 0) return null;
    if (ranked[0].combined < 70) return null;
    return ranked[0].candidate;
}

function buildUnknownPayload(reason: string): TracklistSnapshotPayload {
    return {
        status: "UNKNOWN",
        reason,
        tracks: [],
    };
}

function buildNotSupportedPayload(reason: string): TracklistSnapshotPayload {
    return {
        status: "NOT_SUPPORTED",
        reason,
        tracks: [],
    };
}

async function refreshYandexSnapshot(input: {
    releaseItemId: string;
    title: string;
    artist: string;
    releaseDate: Date | null;
    homeMarket: string;
    deps: TracklistMissingDeps;
}): Promise<{
    snapshotId: string;
    fetched: boolean;
    yandexTracklistFetchFailed: boolean;
    mbRateLimited: boolean;
    counters: MusicBrainzCacheCounters;
}> {
    const latest = await getLatestSnapshot({
        releaseItemId: input.releaseItemId,
        provider: TRACKLIST_PROVIDER_HOME,
        market: input.homeMarket,
    });

    const now = input.deps.now();
    if (latest && now.getTime() - latest.fetchedAt.getTime() < TRACKLIST_SNAPSHOT_FRESH_MS) {
        return {
            snapshotId: latest.id,
            fetched: false,
            yandexTracklistFetchFailed: false,
            mbRateLimited: false,
            counters: emptyCounters(),
        };
    }

    let payload: TracklistSnapshotPayload;
    let yandexTracklistFetchFailed = false;
    try {
        const candidates = await input.deps.yandexClient.searchAlbums(`${input.artist} ${input.title}`, 8);
        const bestCandidate = chooseBestYandexAlbumCandidate({
            title: input.title,
            artist: input.artist,
            releaseDate: input.releaseDate,
        }, candidates);

        if (!bestCandidate) {
            payload = buildUnknownPayload("YANDEX_ALBUM_NOT_FOUND");
        } else {
            const album = await input.deps.yandexClient.fetchAlbumTracklist(bestCandidate.albumId);
            if (!album) {
                yandexTracklistFetchFailed = true;
                payload = buildUnknownPayload("YANDEX_TRACKLIST_FETCH_FAILED");
            } else if (album.tracks.length === 0) {
                payload = buildNotSupportedPayload("YANDEX_TRACKLIST_EMPTY");
            } else {
                payload = {
                    status: "READY",
                    albumId: album.albumId,
                    tracks: album.tracks.map((track) => ({
                        title: track.title,
                        artist: track.artist,
                        position: track.position,
                        durationMs: track.durationMs,
                    })),
                    metadata: {
                        albumTitle: album.title,
                        albumArtist: album.artist,
                        trackCount: album.trackCount,
                    },
                };
            }
        }
    } catch (error) {
        logger.warn("Yandex tracklist snapshot refresh failed", {
            releaseItemId: input.releaseItemId,
            reason: error instanceof Error ? error.message : "UNKNOWN_ERROR",
        });
        yandexTracklistFetchFailed = true;
        payload = buildUnknownPayload("YANDEX_TRACKLIST_EXCEPTION");
    }

    const snapshot = await saveSnapshot({
        releaseItemId: input.releaseItemId,
        provider: TRACKLIST_PROVIDER_HOME,
        market: input.homeMarket,
        payload,
        now,
    });

    return {
        snapshotId: snapshot.id,
        fetched: true,
        yandexTracklistFetchFailed,
        mbRateLimited: false,
        counters: emptyCounters(),
    };
}

async function refreshMusicBrainzSnapshot(input: {
    releaseItemId: string;
    title: string;
    artist: string;
    releaseDate: Date | null;
    deps: TracklistMissingDeps;
}): Promise<{
    snapshotId: string;
    fetched: boolean;
    yandexTracklistFetchFailed: boolean;
    mbRateLimited: boolean;
    counters: MusicBrainzCacheCounters;
}> {
    const latest = await getLatestSnapshot({
        releaseItemId: input.releaseItemId,
        provider: TRACKLIST_PROVIDER_COMPARE,
        market: null,
    });

    const now = input.deps.now();
    if (latest && now.getTime() - latest.fetchedAt.getTime() < TRACKLIST_SNAPSHOT_FRESH_MS) {
        return {
            snapshotId: latest.id,
            fetched: false,
            yandexTracklistFetchFailed: false,
            mbRateLimited: false,
            counters: emptyCounters(),
        };
    }

    let payload: TracklistSnapshotPayload;
    let counters = emptyCounters();
    let mbRateLimited = false;
    try {
        const searchResult = await searchMusicBrainzWithCache({
            title: input.title,
            artist: input.artist,
            date: input.releaseDate?.toISOString() ?? null,
            limit: 8,
            client: input.deps.musicBrainzClient,
        });

        counters = mergeCounters(counters, searchResult.counters);

        if (searchResult.status === "rate_limited") {
            mbRateLimited = true;
            payload = buildUnknownPayload(searchResult.reason ?? "MB_RATE_LIMIT");
        } else if (searchResult.status === "error") {
            payload = buildUnknownPayload(searchResult.reason ?? "MUSICBRAINZ_SEARCH_FAILED");
        } else {
            const bestCandidate = chooseBestMusicBrainzCandidate({
                title: input.title,
                artist: input.artist,
                releaseDate: input.releaseDate,
            }, searchResult.candidates);

            if (!bestCandidate) {
                payload = buildUnknownPayload("MUSICBRAINZ_RELEASE_NOT_FOUND");
            } else {
                const tracklistResult = await fetchMusicBrainzTracklistWithCache(bestCandidate.mbid, {
                    client: input.deps.musicBrainzClient,
                });

                counters = mergeCounters(counters, tracklistResult.counters);

                if (tracklistResult.status === "rate_limited") {
                    mbRateLimited = true;
                    payload = buildUnknownPayload(tracklistResult.reason ?? "MB_RATE_LIMIT");
                } else if (tracklistResult.status === "error") {
                    payload = buildUnknownPayload(tracklistResult.reason ?? "MUSICBRAINZ_TRACKLIST_EXCEPTION");
                } else if (!tracklistResult.tracklist) {
                    payload = buildUnknownPayload("MUSICBRAINZ_TRACKLIST_FETCH_FAILED");
                } else if (tracklistResult.tracklist.tracks.length === 0) {
                    payload = buildNotSupportedPayload("MUSICBRAINZ_TRACKLIST_EMPTY");
                } else {
                    payload = {
                        status: "READY",
                        mbid: tracklistResult.tracklist.mbid,
                        tracks: tracklistResult.tracklist.tracks.map((track) => ({
                            title: track.title,
                            artist: track.artist,
                            position: track.position,
                            durationMs: track.durationMs,
                        })),
                        metadata: {
                            releaseTitle: tracklistResult.tracklist.title,
                            releaseArtist: tracklistResult.tracklist.artist,
                            releaseDate: tracklistResult.tracklist.date,
                            trackCount: tracklistResult.tracklist.trackCount,
                            snapshotHash: tracklistResult.snapshotHash,
                        },
                    };
                }
            }
        }
    } catch (error) {
        logger.warn("MusicBrainz tracklist snapshot refresh failed", {
            releaseItemId: input.releaseItemId,
            reason: error instanceof Error ? error.message : "UNKNOWN_ERROR",
        });
        payload = buildUnknownPayload("MUSICBRAINZ_TRACKLIST_EXCEPTION");
    }

    const snapshot = await saveSnapshot({
        releaseItemId: input.releaseItemId,
        provider: TRACKLIST_PROVIDER_COMPARE,
        market: null,
        payload,
        now,
    });

    return {
        snapshotId: snapshot.id,
        fetched: true,
        yandexTracklistFetchFailed: false,
        mbRateLimited,
        counters,
    };
}

function parseEvidencePayload(value: Prisma.JsonValue | null): {
    thresholds: TracklistMatchThresholds;
    stats: TracklistMatchStats;
    reason: string | null;
    mbid: string | null;
} {
    if (!value || !isRecord(value)) {
        return {
            thresholds: DEFAULT_TRACKLIST_MATCH_THRESHOLDS,
            stats: {
                homeCount: 0,
                compareCount: 0,
                matchedCount: 0,
                missingCount: 0,
            },
            reason: null,
            mbid: null,
        };
    }

    return {
        thresholds: parseThresholds(value.thresholds),
        stats: parseStats(value.matchStats),
        reason: typeof value.reason === "string" ? value.reason : null,
        mbid: typeof value.mbid === "string" ? value.mbid : null,
    };
}

function safeComputedDate(date: Date | null | undefined): string {
    return (date ?? new Date()).toISOString();
}

function providerMarket(source: TracklistSnapshotProvider, homeMarket: string): string | null {
    if (source === TRACKLIST_PROVIDER_HOME) return homeMarket;
    return null;
}

async function upsertMissingTracksRow(input: {
    releaseItemId: string;
    homeMarket: string;
    missingTracks: MissingTrackItem[];
    stats: TracklistMatchStats;
    thresholds: TracklistMatchThresholds;
    reason: string | null;
    mbid: string | null;
    computedAt: Date;
}) {
    const evidencePayload = {
        mbid: input.mbid,
        matchStats: input.stats,
        thresholds: input.thresholds,
        reason: input.reason,
    };

    await prisma.missingTracksInMarket.upsert({
        where: {
            releaseItemId_homeMarket_compareSource: {
                releaseItemId: input.releaseItemId,
                homeMarket: input.homeMarket,
                compareSource: TRACKLIST_COMPARE_SOURCE,
            },
        },
        update: {
            missingTracksJson: JSON.parse(JSON.stringify(input.missingTracks)) as Prisma.InputJsonValue,
            computedAt: input.computedAt,
            evidenceMode: "confirmed",
            evidencePayloadJson: JSON.parse(JSON.stringify(evidencePayload)) as Prisma.InputJsonValue,
        },
        create: {
            id: crypto.randomUUID(),
            releaseItemId: input.releaseItemId,
            homeMarket: input.homeMarket,
            compareSource: TRACKLIST_COMPARE_SOURCE,
            missingTracksJson: JSON.parse(JSON.stringify(input.missingTracks)) as Prisma.InputJsonValue,
            computedAt: input.computedAt,
            evidenceMode: "confirmed",
            evidencePayloadJson: JSON.parse(JSON.stringify(evidencePayload)) as Prisma.InputJsonValue,
        },
    });
}

export async function recomputeMissingTracksForRelease(input: {
    releaseItemId: string;
    homeMarket?: string;
    thresholds?: Partial<TracklistMatchThresholds>;
}): Promise<MissingTracksResponse> {
    const homeMarket = normalizeMarketCode(input.homeMarket, DEFAULT_TRACKLIST_MARKET);
    const [homeSnapshot, compareSnapshot] = await Promise.all([
        getLatestSnapshot({
            releaseItemId: input.releaseItemId,
            provider: TRACKLIST_PROVIDER_HOME,
            market: homeMarket,
        }),
        getLatestSnapshot({
            releaseItemId: input.releaseItemId,
            provider: TRACKLIST_PROVIDER_COMPARE,
            market: null,
        }),
    ]);

    const now = new Date();
    const homePayload = parseSnapshotPayload(homeSnapshot?.payloadJson ?? null);
    const comparePayload = parseSnapshotPayload(compareSnapshot?.payloadJson ?? null);

    const homeTracks = homePayload.tracks ?? [];
    const compareTracks = comparePayload.tracks ?? [];
    const thresholds = {
        ...DEFAULT_TRACKLIST_MATCH_THRESHOLDS,
        ...(input.thresholds ?? {}),
    };

    if (!homeSnapshot || !compareSnapshot) {
        const reason = "SNAPSHOTS_MISSING";
        const stats: TracklistMatchStats = {
            homeCount: homeTracks.length,
            compareCount: compareTracks.length,
            matchedCount: 0,
            missingCount: 0,
        };
        await upsertMissingTracksRow({
            releaseItemId: input.releaseItemId,
            homeMarket,
            missingTracks: [],
            stats,
            thresholds,
            reason,
            mbid: comparePayload.mbid ?? null,
            computedAt: now,
        });

        return {
            releaseId: input.releaseItemId,
            homeMarket,
            compareSource: TRACKLIST_COMPARE_SOURCE,
            missingTracks: [],
            stats,
            evidence: {
                thresholds,
                computedAt: now.toISOString(),
                reason,
                mbid: comparePayload.mbid ?? null,
            },
        };
    }

    if (homePayload.status !== "READY" || comparePayload.status !== "READY") {
        const reason = [
            homePayload.status !== "READY" ? `HOME_${homePayload.status}` : null,
            comparePayload.status !== "READY" ? `COMPARE_${comparePayload.status}` : null,
        ].filter(Boolean).join(";");
        const stats: TracklistMatchStats = {
            homeCount: homeTracks.length,
            compareCount: compareTracks.length,
            matchedCount: 0,
            missingCount: 0,
        };

        await upsertMissingTracksRow({
            releaseItemId: input.releaseItemId,
            homeMarket,
            missingTracks: [],
            stats,
            thresholds,
            reason: reason || "TRACKLIST_NOT_READY",
            mbid: comparePayload.mbid ?? null,
            computedAt: now,
        });

        return {
            releaseId: input.releaseItemId,
            homeMarket,
            compareSource: TRACKLIST_COMPARE_SOURCE,
            missingTracks: [],
            stats,
            evidence: {
                thresholds,
                computedAt: now.toISOString(),
                reason: reason || "TRACKLIST_NOT_READY",
                mbid: comparePayload.mbid ?? null,
            },
        };
    }

    const diff = computeTracklistDiff({
        homeTracks,
        compareTracks,
        thresholds,
    });

    await upsertMissingTracksRow({
        releaseItemId: input.releaseItemId,
        homeMarket,
        missingTracks: diff.missingTracks,
        stats: diff.stats,
        thresholds: diff.thresholds,
        reason: null,
        mbid: comparePayload.mbid ?? null,
        computedAt: now,
    });

    return {
        releaseId: input.releaseItemId,
        homeMarket,
        compareSource: TRACKLIST_COMPARE_SOURCE,
        missingTracks: diff.missingTracks,
        stats: diff.stats,
        evidence: {
            thresholds: diff.thresholds,
            computedAt: now.toISOString(),
            mbid: comparePayload.mbid ?? null,
        },
    };
}

export async function getReleaseTracklistSnapshot(input: {
    releaseItemId: string;
    source: TracklistSnapshotProvider;
    homeMarket?: string;
}): Promise<ReleaseTracklistResponse | null> {
    const homeMarket = normalizeMarketCode(input.homeMarket, DEFAULT_TRACKLIST_MARKET);
    const market = providerMarket(input.source, homeMarket);

    const snapshot = await getLatestSnapshot({
        releaseItemId: input.releaseItemId,
        provider: input.source,
        market,
    });

    if (!snapshot) return null;
    const payload = parseSnapshotPayload(snapshot.payloadJson);

    return {
        releaseId: input.releaseItemId,
        source: input.source,
        market,
        fetchedAt: snapshot.fetchedAt.toISOString(),
        hash: snapshot.hash,
        status: payload.status,
        tracklist: payload.tracks ?? [],
        payload,
    };
}

export async function getMissingTracksForRelease(input: {
    releaseItemId: string;
    homeMarket?: string;
}): Promise<MissingTracksResponse> {
    const homeMarket = normalizeMarketCode(input.homeMarket, DEFAULT_TRACKLIST_MARKET);
    const [missingRow, homeSnapshot, compareSnapshot] = await Promise.all([
        prisma.missingTracksInMarket.findUnique({
            where: {
                releaseItemId_homeMarket_compareSource: {
                    releaseItemId: input.releaseItemId,
                    homeMarket,
                    compareSource: TRACKLIST_COMPARE_SOURCE,
                },
            },
        }),
        getLatestSnapshot({
            releaseItemId: input.releaseItemId,
            provider: TRACKLIST_PROVIDER_HOME,
            market: homeMarket,
        }),
        getLatestSnapshot({
            releaseItemId: input.releaseItemId,
            provider: TRACKLIST_PROVIDER_COMPARE,
            market: null,
        }),
    ]);

    const latestSnapshotAt = [homeSnapshot?.fetchedAt, compareSnapshot?.fetchedAt]
        .filter((value): value is Date => Boolean(value))
        .sort((left, right) => right.getTime() - left.getTime())[0];

    if (!missingRow || (latestSnapshotAt && missingRow.computedAt < latestSnapshotAt)) {
        return recomputeMissingTracksForRelease({
            releaseItemId: input.releaseItemId,
            homeMarket,
        });
    }

    const evidencePayload = parseEvidencePayload(missingRow.evidencePayloadJson);
    const missingTracks = parseMissingTracksJson(missingRow.missingTracksJson);

    return {
        releaseId: input.releaseItemId,
        homeMarket,
        compareSource: TRACKLIST_COMPARE_SOURCE,
        missingTracks,
        stats: evidencePayload.stats,
        evidence: {
            thresholds: evidencePayload.thresholds,
            computedAt: safeComputedDate(missingRow.computedAt),
            reason: evidencePayload.reason,
            mbid: evidencePayload.mbid,
        },
    };
}

export async function refreshTracklistSnapshotsForRelease(
    input: {
        releaseItemId: string;
        homeMarket?: string;
    },
    overrides: Partial<TracklistMissingDeps> = {}
): Promise<{
    tracklistSnapshotsFetched: number;
    mbRateLimited: boolean;
    yandexTracklistFetchFailCount: number;
    counters: MusicBrainzCacheCounters;
}> {
    const deps: TracklistMissingDeps = {
        ...defaultDeps,
        ...overrides,
    };
    const homeMarket = normalizeMarketCode(input.homeMarket, DEFAULT_TRACKLIST_MARKET);
    const release = await prisma.releaseItem.findUnique({
        where: { id: input.releaseItemId },
        select: {
            id: true,
            title: true,
            artist: true,
            release: true,
        },
    });

    if (!release) {
        throw new Error("RELEASE_NOT_FOUND");
    }

    const [yandexSnapshot, musicBrainzSnapshot] = await Promise.all([
        refreshYandexSnapshot({
            releaseItemId: release.id,
            title: release.title,
            artist: release.artist,
            releaseDate: release.release,
            homeMarket,
            deps,
        }),
        refreshMusicBrainzSnapshot({
            releaseItemId: release.id,
            title: release.title,
            artist: release.artist,
            releaseDate: release.release,
            deps,
        }),
    ]);

    return {
        tracklistSnapshotsFetched: Number(yandexSnapshot.fetched) + Number(musicBrainzSnapshot.fetched),
        mbRateLimited: musicBrainzSnapshot.mbRateLimited,
        yandexTracklistFetchFailCount: yandexSnapshot.yandexTracklistFetchFailed ? 1 : 0,
        counters: mergeCounters(yandexSnapshot.counters, musicBrainzSnapshot.counters),
    };
}

export async function runTracklistMissingBackfill(
    input: {
        homeMarket?: string;
        limit?: number;
        mode?: TracklistBackfillMode;
        requestId?: string;
    },
    overrides: Partial<TracklistMissingDeps> = {}
): Promise<TracklistBackfillResult> {
    const startedAt = Date.now();
    const homeMarket = normalizeMarketCode(input.homeMarket, DEFAULT_TRACKLIST_MARKET);
    const mode = input.mode ?? "full";
    const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 20)));

    const cursorKey = tracklistCursorKey(homeMarket, mode);
    const rawCursor = await redis.get(cursorKey);
    let cursor = parseBackfillCursor(rawCursor);

    const fetchBatch = async (activeCursor: TracklistBackfillCursor | null) => {
        return prisma.missingInMarket.findMany({
            where: buildMissingInMarketWhere({
                homeMarket,
                cursor: activeCursor,
            }),
            select: {
                releaseItemId: true,
                computedAt: true,
                updatedAt: true,
            },
            orderBy: [
                { computedAt: "desc" },
                { updatedAt: "desc" },
                { releaseItemId: "asc" },
            ],
            take: limit + 1,
        });
    };

    let indexRows = await fetchBatch(cursor);
    if (indexRows.length === 0 && cursor) {
        await redis.del(cursorKey);
        cursor = null;
        indexRows = await fetchBatch(null);
    }

    const hasMore = indexRows.length > limit;
    const batchRows = indexRows.slice(0, limit);
    const releaseIds = Array.from(new Set(batchRows.map((row) => row.releaseItemId)));
    let tracklistSnapshotsFetched = 0;
    let missingTracksComputed = 0;
    let mbCacheHit = 0;
    let mbCacheMiss = 0;
    let mbRateLimitedCount = 0;
    let yandexTracklistFetchFailCount = 0;
    let missingTracksNotSupportedCount = 0;
    let skippedReleases = 0;

    for (const releaseItemId of releaseIds) {
        try {
            if (mode !== "tracklist_compute_only") {
                const snapshots = await refreshTracklistSnapshotsForRelease({
                    releaseItemId,
                    homeMarket,
                }, overrides);

                tracklistSnapshotsFetched += snapshots.tracklistSnapshotsFetched;
                yandexTracklistFetchFailCount += snapshots.yandexTracklistFetchFailCount;
                mbCacheHit += snapshots.counters.mbCacheHit;
                mbCacheMiss += snapshots.counters.mbCacheMiss;
                mbRateLimitedCount += snapshots.counters.mbRateLimitedCount;

                if (snapshots.mbRateLimited) {
                    skippedReleases += 1;
                    logger.warn("Tracklist missing backfill release skipped", {
                        requestId: input.requestId,
                        releaseItemId,
                        reason: "MB_RATE_LIMIT",
                    });
                    continue;
                }
            }

            if (mode !== "tracklist_refresh_only") {
                const recomputed = await recomputeMissingTracksForRelease({
                    releaseItemId,
                    homeMarket,
                });
                missingTracksComputed += 1;

                if (isTracklistNotSupportedReason(recomputed.evidence.reason)) {
                    missingTracksNotSupportedCount += 1;
                }
            }
        } catch (error) {
            skippedReleases += 1;
            logger.warn("Tracklist missing backfill release failed", {
                requestId: input.requestId,
                releaseItemId,
                reason: error instanceof Error ? error.message : "UNKNOWN_ERROR",
            });
        }
    }

    let nextCursor: TracklistBackfillCursor | null = null;
    if (batchRows.length > 0 && hasMore) {
        nextCursor = buildCursorFromRow(batchRows[batchRows.length - 1]);
        await redis.set(cursorKey, JSON.stringify(nextCursor));
    } else {
        await redis.del(cursorKey);
    }

    const durationMs = Date.now() - startedAt;
    logger.metric("ingest_tracklist_snapshot_duration_ms", durationMs, {
        homeMarket,
        mode,
    });
    logger.metric("missing_tracks_computed_count", missingTracksComputed, {
        homeMarket,
        mode,
    });
    logger.metric("yandex_tracklist_fetch_fail_count", yandexTracklistFetchFailCount, {
        homeMarket,
        mode,
    });
    logger.metric("missing_tracks_not_supported_count", missingTracksNotSupportedCount, {
        homeMarket,
        mode,
    });

    logger.info("Tracklist missing backfill completed", {
        requestId: input.requestId,
        homeMarket,
        mode,
        limit,
        cursor: nextCursor,
        processedReleases: releaseIds.length,
        tracklistSnapshotsFetched,
        missingTracksComputed,
        mbCacheHit,
        mbCacheMiss,
        mbRateLimitedCount,
        yandexTracklistFetchFailCount,
        missingTracksNotSupportedCount,
        skippedReleases,
        durationMs,
    });

    return {
        homeMarket,
        mode,
        limit,
        cursor: nextCursor,
        processedReleases: releaseIds.length,
        tracklistSnapshotsFetched,
        missingTracksComputed,
        mbCacheHit,
        mbCacheMiss,
        mbRateLimitedCount,
        yandexTracklistFetchFailCount,
        missingTracksNotSupportedCount,
        skippedReleases,
        durationMs,
    };
}

export const __tracklistInternals = {
    parseSnapshotPayload,
    parseMissingTracksJson,
    parseEvidencePayload,
    chooseBestYandexAlbumCandidate,
    chooseBestMusicBrainzCandidate,
    normalizeTrackArray,
    findMissingReason,
    TRACKLIST_COMPARE_SOURCE,
};
