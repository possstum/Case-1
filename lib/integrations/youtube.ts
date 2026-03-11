/**
 * YouTube Data API v3 Integration
 * Supports YouTube Music-oriented search and video enrichment.
 */

import { redis } from "@/lib/redis";
import { NormalizedReleaseVariant, SearchVariantMeta } from "@/types/integration";
import { getYouTubeApiKey } from "@/lib/config/runtimeEnv";
import { logger } from "@/lib/observability/logger";
import { prisma } from "@/lib/prisma";

const SEARCH_CACHE_VERSION = "v3";
const SEARCH_CACHE_KEY_PREFIX = "yt_music_search";
const NEGATIVE_CACHE_KEY_PREFIX = "yt_music_negative";
const DEFAULT_SEARCH_CACHE_TTL_SECONDS = 60 * 60 * 3;
const MIN_SEARCH_CACHE_TTL_SECONDS = 60 * 60;
const MAX_SEARCH_CACHE_TTL_SECONDS = 60 * 60 * 6;
const DEFAULT_NEGATIVE_CACHE_TTL_SECONDS = 60 * 5;
const MIN_NEGATIVE_CACHE_TTL_SECONDS = 60 * 2;
const MAX_NEGATIVE_CACHE_TTL_SECONDS = 60 * 10;
const QUOTA_KEY = "youtube_quota_usage_today";
const DAILY_QUOTA_LIMIT = 9000;
const MUSIC_VIDEO_CATEGORY_ID = "10";
const TRACK_MIN_DURATION_MS = 30_000;
const TRACK_MAX_DURATION_MS = 15 * 60 * 1000;
const EMPTY_RESULT_CACHE_TTL_ON_FAILURE = 60 * 5;
const DB_FALLBACK_CANDIDATE_LIMIT_MULTIPLIER = 6;
const DB_FALLBACK_MAX_CANDIDATES = 120;
const QUOTA_LOCK_USAGE = 100_000;
const ARTIST_CHANNEL_TOPIC_SUFFIX = /-\s*topic$/i;
const FEAT_TOKEN_REGEX = /\b(?:feat(?:uring)?|ft)\.?\b/i;
const FEAT_CAPTURE_REGEX = /\b(?:feat(?:uring)?|ft)\.?\s+([^\)\]\-|–—]+)/gi;
const NON_RELEASE_TITLE_HINTS =
    /\b(?:official\s+music\s+video|official\s+video|lyric(?:s)?\s+video|live|concert|performance|shorts?|karaoke|cover|visualizer)\b/i;
const RELEASE_AUDIO_HINTS = /\b(?:official\s+audio|audio)\b/i;

type YouTubeMusicSearchType = "track" | "artist";

interface YoutubeSearchResponse {
    nextPageToken?: string;
    items?: Array<{
        id?: { videoId?: string; channelId?: string };
        snippet?: {
            title?: string;
            channelTitle?: string;
            channelId?: string;
            thumbnails?: {
                high?: { url?: string };
                default?: { url?: string };
            };
        };
    }>;
}

export type YoutubeSearchItem = NonNullable<YoutubeSearchResponse["items"]>[number];

interface YoutubeVideosResponse {
    items?: Array<{
        id: string;
        contentDetails?: {
            duration?: string;
        };
    }>;
}

interface YouTubeMusicSearchInput {
    query: string;
    limit?: number;
    types?: YouTubeMusicSearchType[];
    homeMarket?: string;
    compareMarkets?: string[];
    regionCode?: string;
    relevanceLanguage?: string;
}

type YouTubeEndpoint = "/youtube/v3/search" | "/youtube/v3/videos";
type YouTubeFailureCode =
    | "YOUTUBE_API_KEY_MISSING"
    | "YOUTUBE_QUOTA_EXCEEDED"
    | "YOUTUBE_INTERNAL_QUOTA_GUARD_EXCEEDED"
    | "YOUTUBE_SEARCH_FAILED"
    | "YOUTUBE_VIDEOS_FAILED"
    | "YOUTUBE_REQUEST_FAILED";

type YouTubeFailure = {
    code: YouTubeFailureCode;
    endpoint: YouTubeEndpoint;
    params: Record<string, string | number | null>;
    status?: number;
    reason?: string;
    message?: string;
};

type YouTubeApiErrorPayload = {
    error?: {
        code?: number;
        message?: string;
        errors?: Array<{
            reason?: string;
            message?: string;
        }>;
    };
};

type YouTubeFallbackRow = {
    sourceId: string;
    providerId: string | null;
    url: string | null;
    externalUrl: string | null;
    title: string | null;
    artist: string | null;
    coverUrl: string | null;
    durationMs: number | null;
    isPlayable: boolean;
    updatedAt: Date;
    releaseItem: {
        title: string;
        artist: string;
        coverUrl: string | null;
    };
};

type YouTubeSearchCacheContext = {
    normalizedQuery: string;
    limit: number;
    types: YouTubeMusicSearchType[];
    homeMarket: string;
    compareMarkets: string[];
    regionCode: string;
    relevanceLanguage: string;
};

function readTtlSecondsFromEnv(input: {
    key: string;
    fallback: number;
    min: number;
    max: number;
}): number {
    const raw = process.env[input.key];
    if (!raw) return input.fallback;

    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return input.fallback;

    const rounded = Math.floor(parsed);
    return Math.max(input.min, Math.min(input.max, rounded));
}

const SEARCH_CACHE_TTL_SECONDS = readTtlSecondsFromEnv({
    key: "YOUTUBE_SEARCH_CACHE_TTL_SECONDS",
    fallback: DEFAULT_SEARCH_CACHE_TTL_SECONDS,
    min: MIN_SEARCH_CACHE_TTL_SECONDS,
    max: MAX_SEARCH_CACHE_TTL_SECONDS,
});

const NEGATIVE_CACHE_TTL_SECONDS = readTtlSecondsFromEnv({
    key: "YOUTUBE_NEGATIVE_CACHE_TTL_SECONDS",
    fallback: DEFAULT_NEGATIVE_CACHE_TTL_SECONDS,
    min: MIN_NEGATIVE_CACHE_TTL_SECONDS,
    max: MAX_NEGATIVE_CACHE_TTL_SECONDS,
});

function parseIsoDuration(duration: string): number | undefined {
    if (!duration) return undefined;
    const match = duration.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!match) return undefined;
    const hours = parseInt(match[1] || "0", 10);
    const minutes = parseInt(match[2] || "0", 10);
    const seconds = parseInt(match[3] || "0", 10);
    return (hours * 3600 + minutes * 60 + seconds) * 1000;
}

function normalizeArtistName(name: string | undefined): string {
    if (!name) return "Unknown Artist";
    return name.replace(ARTIST_CHANNEL_TOPIC_SUFFIX, "").trim();
}

function normalizeLookupText(value: string): string {
    return value
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\w\sа-яё]/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function normalizeMarketCode(value: string | undefined): string {
    const normalized = (value ?? "").trim().toUpperCase();
    if (normalized.length !== 2) return "NA";
    return normalized;
}

function normalizeCompareMarkets(values: string[] | undefined): string[] {
    if (!values || values.length === 0) return [];
    return Array.from(new Set(
        values
            .map((value) => normalizeMarketCode(value))
            .filter((value) => value !== "NA")
    )).sort();
}

function normalizeLanguageCode(value: string | undefined): string {
    const normalized = (value ?? "").trim().toLowerCase();
    if (!normalized) return "none";
    if (!/^[a-z]{2}$/.test(normalized)) return "none";
    return normalized;
}

function normalizeSearchCacheQuery(query: string): string {
    const normalized = normalizeLookupText(query);
    return normalized || query.trim().toLowerCase();
}

function encodeCachePart(value: string): string {
    return encodeURIComponent(value || "_");
}

function buildSearchCacheKey(context: YouTubeSearchCacheContext): string {
    const endpointParams = [
        `types=${context.types.join("-")}`,
        `limit=${context.limit}`,
        `videoCategoryId=${MUSIC_VIDEO_CATEGORY_ID}`,
        "videoEmbeddable=true",
        `regionCode=${context.regionCode}`,
        `relevanceLanguage=${context.relevanceLanguage}`,
    ].join("|");
    const compareMarkets = context.compareMarkets.length > 0 ? context.compareMarkets.join("-") : "none";
    return [
        SEARCH_CACHE_KEY_PREFIX,
        SEARCH_CACHE_VERSION,
        `query=${encodeCachePart(context.normalizedQuery)}`,
        `params=${encodeCachePart(endpointParams)}`,
        `home=${context.homeMarket}`,
        `compare=${compareMarkets}`,
    ].join(":");
}

function buildNegativeCacheKey(context: YouTubeSearchCacheContext): string {
    const endpointParams = [
        `types=${context.types.join("-")}`,
        `videoCategoryId=${MUSIC_VIDEO_CATEGORY_ID}`,
        "videoEmbeddable=true",
        `regionCode=${context.regionCode}`,
        `relevanceLanguage=${context.relevanceLanguage}`,
    ].join("|");
    const compareMarkets = context.compareMarkets.length > 0 ? context.compareMarkets.join("-") : "none";
    return [
        NEGATIVE_CACHE_KEY_PREFIX,
        SEARCH_CACHE_VERSION,
        `query=${encodeCachePart(context.normalizedQuery)}`,
        `params=${encodeCachePart(endpointParams)}`,
        `home=${context.homeMarket}`,
        `compare=${compareMarkets}`,
    ].join(":");
}

function buildCacheLogContext(context: YouTubeSearchCacheContext) {
    return {
        integration: "youtube",
        normalizedQuery: context.normalizedQuery,
        types: context.types,
        limit: context.limit,
        homeMarket: context.homeMarket,
        compareMarkets: context.compareMarkets,
        regionCode: context.regionCode,
        relevanceLanguage: context.relevanceLanguage,
        endpointParams: {
            types: context.types,
            limit: context.limit,
            videoCategoryId: MUSIC_VIDEO_CATEGORY_ID,
            videoEmbeddable: true,
            regionCode: context.regionCode,
            relevanceLanguage: context.relevanceLanguage,
        },
    };
}

function markYouTubeCache(kind: "hit" | "miss", context: YouTubeSearchCacheContext) {
    logger.metric(kind === "hit" ? "youtube_cache_hit" : "youtube_cache_miss", 1, {
        integration: "youtube",
        homeMarket: context.homeMarket,
        compareMarkets: context.compareMarkets.length > 0 ? context.compareMarkets.join("-") : "none",
        regionCode: context.regionCode,
        relevanceLanguage: context.relevanceLanguage,
        types: context.types.join("-"),
        limit: context.limit,
    });
}

function markYouTubeQuotaExceeded(reason: "api_quota_exceeded" | "guard_block") {
    logger.metric("youtube_quota_exceeded_count", 1, {
        integration: "youtube",
        reason,
    });
}

function markYouTubeDbFallbackUsed(input: {
    trigger: "negative_cache" | "api_degraded";
    context: YouTubeSearchCacheContext;
    resultCount: number;
}) {
    logger.metric("youtube_db_fallback_used_count", 1, {
        integration: "youtube",
        trigger: input.trigger,
        homeMarket: input.context.homeMarket,
        compareMarkets: input.context.compareMarkets.length > 0 ? input.context.compareMarkets.join("-") : "none",
        types: input.context.types.join("-"),
        resultCount: input.resultCount,
    });
}

function markYouTubeNegativeCacheUsed(context: YouTubeSearchCacheContext) {
    logger.metric("youtube_negative_cache_used_count", 1, {
        integration: "youtube",
        homeMarket: context.homeMarket,
        compareMarkets: context.compareMarkets.length > 0 ? context.compareMarkets.join("-") : "none",
        types: context.types.join("-"),
    });
}

function stampSearchMeta(
    variants: NormalizedReleaseVariant[],
    meta: SearchVariantMeta
): NormalizedReleaseVariant[] {
    return variants.map((variant) => ({
        ...variant,
        searchMeta: {
            ...(variant.searchMeta ?? {}),
            ...meta,
        },
    }));
}

function parseNegativeCacheDegradedReason(rawPayload: string | null): string | undefined {
    if (!rawPayload) return undefined;

    try {
        const parsed = JSON.parse(rawPayload) as { code?: string };
        return typeof parsed.code === "string" && parsed.code.length > 0
            ? parsed.code
            : undefined;
    } catch {
        return undefined;
    }
}

function isQuotaBlockingFailure(code: YouTubeFailureCode | undefined): boolean {
    return code === "YOUTUBE_QUOTA_EXCEEDED" || code === "YOUTUBE_INTERNAL_QUOTA_GUARD_EXCEEDED";
}

async function setNegativeCacheForFailure(input: {
    failure: YouTubeFailure;
    context: YouTubeSearchCacheContext;
    negativeCacheKey: string;
}) {
    if (!isQuotaBlockingFailure(input.failure.code)) return;

    await redis.setex(
        input.negativeCacheKey,
        NEGATIVE_CACHE_TTL_SECONDS,
        JSON.stringify({
            code: input.failure.code,
            status: input.failure.status ?? null,
            reason: input.failure.reason ?? null,
            endpoint: input.failure.endpoint,
            at: new Date().toISOString(),
        })
    );

    logger.warn("YouTube negative cache set", {
        ...buildCacheLogContext(input.context),
        negativeCacheKey: input.negativeCacheKey,
        negativeCacheTtlSeconds: NEGATIVE_CACHE_TTL_SECONDS,
        failureCode: input.failure.code,
        failureStatus: input.failure.status ?? null,
        failureReason: input.failure.reason ?? null,
    });
}

function parseYouTubeApiError(rawBody: string | null | undefined): {
    reason?: string;
    message?: string;
    detail?: string;
} {
    if (!rawBody) return {};

    const detail = rawBody.trim();
    if (!detail) return {};

    try {
        const parsed = JSON.parse(detail) as YouTubeApiErrorPayload;
        const first = parsed.error?.errors?.[0];
        return {
            reason: first?.reason,
            message: first?.message ?? parsed.error?.message,
            detail: detail.length > 600 ? `${detail.slice(0, 600)}...` : detail,
        };
    } catch {
        return {
            detail: detail.length > 600 ? `${detail.slice(0, 600)}...` : detail,
        };
    }
}

function secondsUntilEndOfUtcDay(): number {
    const now = new Date();
    const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const diffMs = nextDay - now.getTime();
    return Math.max(60, Math.ceil(diffMs / 1000));
}

function buildTodayQuotaKey(): string {
    const todayStr = new Date().toISOString().split("T")[0];
    return `${QUOTA_KEY}_${todayStr}`;
}

function isRecoverableFailure(code: YouTubeFailureCode | undefined): boolean {
    if (!code) return false;
    return code === "YOUTUBE_QUOTA_EXCEEDED"
        || code === "YOUTUBE_INTERNAL_QUOTA_GUARD_EXCEEDED"
        || code === "YOUTUBE_SEARCH_FAILED"
        || code === "YOUTUBE_REQUEST_FAILED";
}

function shouldUseDbFallback(failure: YouTubeFailure | null): boolean {
    return Boolean(failure && isRecoverableFailure(failure.code));
}

function scoreDbFallbackRow(input: {
    row: YouTubeFallbackRow;
    normalizedQuery: string;
    queryTokens: string[];
}): number {
    const title = normalizeLookupText(input.row.title ?? input.row.releaseItem.title);
    const artist = normalizeLookupText(input.row.artist ?? input.row.releaseItem.artist);

    let score = 0;
    if (input.normalizedQuery && (title.includes(input.normalizedQuery) || artist.includes(input.normalizedQuery))) {
        score += 30;
    }

    for (const token of input.queryTokens) {
        if (!token) continue;
        if (title.includes(token)) score += 8;
        if (artist.includes(token)) score += 10;
    }

    if (title.includes("official")) score += 1;
    if (artist.endsWith("vevo")) score += 1;
    return score;
}

function toYouTubeVariantFromDb(row: YouTubeFallbackRow): NormalizedReleaseVariant | null {
    const providerId = row.providerId ?? row.sourceId;
    if (!providerId) return null;

    const title = row.title ?? row.releaseItem.title ?? "Unknown Title";
    const artist = row.artist ?? row.releaseItem.artist ?? "Unknown Artist";
    const url = row.externalUrl ?? row.url ?? `https://music.youtube.com/watch?v=${providerId}`;
    const externalUrl = row.externalUrl ?? url;
    const coverUrl = row.coverUrl ?? row.releaseItem.coverUrl ?? null;

    return {
        sourceProvider: "youtube",
        sourceId: row.sourceId ?? providerId,
        provider: "youtube",
        providerId,
        externalUrl,
        isPlayable: true,
        url,
        embedUrl: `https://www.youtube.com/embed/${providerId}?autoplay=0`,
        previewUrl: null,
        previewKind: "EMBED_IFRAME",
        title,
        artist,
        coverUrl,
        durationMs: row.durationMs ?? undefined,
        releaseType: "track",
    };
}

async function searchYouTubeVariantsFromDb(query: string, limit: number): Promise<NormalizedReleaseVariant[]> {
    const normalizedQuery = normalizeLookupText(query);
    if (!normalizedQuery) return [];

    const queryTokens = normalizedQuery
        .split(" ")
        .filter((token) => token.length > 1)
        .slice(0, 6);
    const rawNeedles = Array.from(new Set([query, normalizedQuery, ...queryTokens].filter(Boolean)));
    const whereClauses = rawNeedles.flatMap((needle) => [
        { title: { contains: needle, mode: "insensitive" as const } },
        { artist: { contains: needle, mode: "insensitive" as const } },
        { releaseItem: { title: { contains: needle, mode: "insensitive" as const } } },
        { releaseItem: { artist: { contains: needle, mode: "insensitive" as const } } },
    ]);

    if (whereClauses.length === 0) return [];

    try {
        const candidates = await prisma.releaseSourceVariant.findMany({
            where: {
                AND: [
                    {
                        OR: [
                            { provider: "youtube" },
                            { sourceProvider: "youtube" },
                        ],
                    },
                    {
                        OR: whereClauses,
                    },
                ],
            },
            select: {
                sourceId: true,
                providerId: true,
                url: true,
                externalUrl: true,
                title: true,
                artist: true,
                coverUrl: true,
                durationMs: true,
                isPlayable: true,
                updatedAt: true,
                releaseItem: {
                    select: {
                        title: true,
                        artist: true,
                        coverUrl: true,
                    },
                },
            },
            orderBy: {
                updatedAt: "desc",
            },
            take: Math.min(DB_FALLBACK_MAX_CANDIDATES, Math.max(30, limit * DB_FALLBACK_CANDIDATE_LIMIT_MULTIPLIER)),
        });

        const ranked = candidates
            .map((row) => ({
                row,
                score: scoreDbFallbackRow({
                    row,
                    normalizedQuery,
                    queryTokens,
                }),
            }))
            .filter((entry) => entry.score > 0)
            .sort((left, right) => {
                if (left.score !== right.score) return right.score - left.score;
                return right.row.updatedAt.getTime() - left.row.updatedAt.getTime();
            });

        const unique = new Map<string, NormalizedReleaseVariant>();
        for (const entry of ranked) {
            const mapped = toYouTubeVariantFromDb(entry.row);
            if (!mapped) continue;
            const dedupeKey = mapped.providerId ?? mapped.sourceId;
            if (!dedupeKey || unique.has(dedupeKey)) continue;
            unique.set(dedupeKey, mapped);
            if (unique.size >= limit) break;
        }

        return Array.from(unique.values());
    } catch (error) {
        logger.error("YouTube DB fallback failed", error, {
            integration: "youtube",
            query,
            limit,
        });
        return [];
    }
}

export function extractFeaturedArtistsFromTitle(title: string | undefined): string[] {
    if (!title) return [];

    const featured = new Map<string, string>();
    const matcher = new RegExp(FEAT_CAPTURE_REGEX.source, "gi");
    let match: RegExpExecArray | null;
    while ((match = matcher.exec(title)) !== null) {
        const rawGroup = match[1];
        const chunks = rawGroup
            .split(/\s*(?:,|&|\/|;|\s+and\s+|\s+x\s+)\s*/i)
            .map((part) => part
                .replace(/[()[\]"'`]/g, " ")
                .replace(/\b(?:official|audio|video|lyric|lyrics)\b/gi, " ")
                .replace(/\s+/g, " ")
                .trim()
            )
            .filter(Boolean);

        for (const chunk of chunks) {
            const key = normalizeLookupText(chunk);
            if (key && !featured.has(key)) {
                featured.set(key, chunk);
            }
        }
    }

    return Array.from(featured.values());
}

export function buildTrackArtistFromSnippet(channelTitle: string | undefined, trackTitle: string | undefined): string {
    const primaryArtist = normalizeArtistName(channelTitle);
    const primaryKey = normalizeLookupText(primaryArtist);

    const featured = extractFeaturedArtistsFromTitle(trackTitle)
        .filter((artist) => normalizeLookupText(artist) !== primaryKey);

    if (featured.length === 0) {
        return primaryArtist;
    }

    return `${primaryArtist} ft ${featured.join(", ")}`;
}

export function isLikelyReleaseTrackItem(item: YoutubeSearchItem): boolean {
    const title = item.snippet?.title ?? "";
    const channelTitle = item.snippet?.channelTitle ?? "";

    if (ARTIST_CHANNEL_TOPIC_SUFFIX.test(channelTitle)) return true;
    if (NON_RELEASE_TITLE_HINTS.test(title) && !RELEASE_AUDIO_HINTS.test(title)) return false;
    return true;
}

function scoreTrackSearchItem(item: YoutubeSearchItem, query: string): number {
    const title = item.snippet?.title ?? "";
    const channelTitle = item.snippet?.channelTitle ?? "";
    const normalizedTitle = normalizeLookupText(title);
    const normalizedChannel = normalizeLookupText(channelTitle);
    const queryTokens = normalizeLookupText(query)
        .split(" ")
        .filter((token) => token.length > 2)
        .slice(0, 6);

    let score = 0;
    if (ARTIST_CHANNEL_TOPIC_SUFFIX.test(channelTitle)) score += 5;
    if (isLikelyReleaseTrackItem(item)) score += 2;
    if (FEAT_TOKEN_REGEX.test(title)) score += 1;

    for (const token of queryTokens) {
        if (normalizedTitle.includes(token)) score += 1;
        if (normalizedChannel.includes(token)) score += 1;
    }

    if (NON_RELEASE_TITLE_HINTS.test(title) && !ARTIST_CHANNEL_TOPIC_SUFFIX.test(channelTitle)) {
        score -= 3;
    }

    return score;
}

function dedupeSearchItems(items: YoutubeSearchItem[]): YoutubeSearchItem[] {
    const unique = new Map<string, YoutubeSearchItem>();

    for (const item of items) {
        const videoId = item.id?.videoId;
        const channelId = item.id?.channelId || item.snippet?.channelId;
        const key = videoId ? `video:${videoId}` : channelId ? `channel:${channelId}` : null;
        if (!key || unique.has(key)) continue;
        unique.set(key, item);
    }

    return Array.from(unique.values());
}

async function fetchReleaseTrackItems(
    query: string,
    limit: number,
    regionCode: string | undefined,
    relevanceLanguage: string | undefined,
    onFailure?: (failure: YouTubeFailure) => void
): Promise<YoutubeSearchItem[]> {
    const releaseLimit = Math.max(1, Math.ceil(limit * 0.7));
    const featLimit = Math.max(1, limit - releaseLimit);

    const [releaseRows, featRows] = await Promise.all([
        fetchYouTubeSearchItems({
            query: `${query} topic`,
            type: "video",
            limit: releaseLimit,
            regionCode,
            relevanceLanguage,
            onFailure,
        }),
        fetchYouTubeSearchItems({
            query: `${query} feat`,
            type: "video",
            limit: featLimit,
            regionCode,
            relevanceLanguage,
            onFailure,
        }),
    ]);

    let merged = dedupeSearchItems([...releaseRows, ...featRows]);

    if (merged.length < Math.min(limit, 10)) {
        const fallbackRows = await fetchYouTubeSearchItems({
            query,
            type: "video",
            limit,
            regionCode,
            relevanceLanguage,
            onFailure,
        });
        merged = dedupeSearchItems([...merged, ...fallbackRows]);
    }

    const releaseLikeRows = merged.filter(isLikelyReleaseTrackItem);
    const preferredRows = releaseLikeRows.length > 0 ? releaseLikeRows : merged;

    return [...preferredRows]
        .sort((a, b) => scoreTrackSearchItem(b, query) - scoreTrackSearchItem(a, query))
        .slice(0, limit);
}

async function incrementQuotaUsage(units: number): Promise<boolean> {
    const key = buildTodayQuotaKey();

    const currentUsage = await redis.incrby(key, units);
    if (currentUsage === units) {
        await redis.expire(key, secondsUntilEndOfUtcDay());
    }

    if (currentUsage > DAILY_QUOTA_LIMIT) {
        markYouTubeQuotaExceeded("guard_block");
        logger.warn("YouTube quota guard blocked request", {
            integration: "youtube",
            code: "YOUTUBE_INTERNAL_QUOTA_GUARD_EXCEEDED",
            currentUsage,
            dailyQuotaLimit: DAILY_QUOTA_LIMIT,
        });
        return false;
    }

    return true;
}

async function fetchYouTubeSearchItems(input: {
    query: string;
    type: "video" | "channel";
    limit: number;
    regionCode?: string;
    relevanceLanguage?: string;
    onFailure?: (failure: YouTubeFailure) => void;
}): Promise<YoutubeSearchItem[]> {
    const apiKey = getYouTubeApiKey();
    if (!apiKey) {
        input.onFailure?.({
            code: "YOUTUBE_API_KEY_MISSING",
            endpoint: "/youtube/v3/search",
            params: {
                q: input.query,
                type: input.type,
                maxResults: input.limit,
                regionCode: input.regionCode ?? null,
                relevanceLanguage: input.relevanceLanguage ?? null,
            },
            message: "YOUTUBE_API_KEY is not configured",
        });
        return [];
    }

    const target = Math.max(1, Math.floor(input.limit));
    const maxResultsPerPage = Math.min(50, target);
    const items: YoutubeSearchItem[] = [];
    let pageToken: string | undefined;

    while (items.length < target) {
        const canSpendQuota = await incrementQuotaUsage(100);
        if (!canSpendQuota) {
            input.onFailure?.({
                code: "YOUTUBE_INTERNAL_QUOTA_GUARD_EXCEEDED",
                endpoint: "/youtube/v3/search",
                params: {
                    q: input.query,
                    type: input.type,
                    maxResults: Math.min(maxResultsPerPage, target - items.length),
                    pageToken: pageToken ?? null,
                    regionCode: input.regionCode ?? null,
                    relevanceLanguage: input.relevanceLanguage ?? null,
                },
                message: "Internal YouTube quota guard exceeded",
            });
            break;
        }

        const searchUrl = new URL("https://www.googleapis.com/youtube/v3/search");
        searchUrl.searchParams.append("part", "snippet");
        searchUrl.searchParams.append("q", input.query);
        searchUrl.searchParams.append("type", input.type);
        searchUrl.searchParams.append("maxResults", String(Math.min(maxResultsPerPage, target - items.length)));
        searchUrl.searchParams.append("key", apiKey);
        if (pageToken) {
            searchUrl.searchParams.append("pageToken", pageToken);
        }
        if (input.regionCode) {
            searchUrl.searchParams.append("regionCode", input.regionCode);
        }
        if (input.relevanceLanguage) {
            searchUrl.searchParams.append("relevanceLanguage", input.relevanceLanguage);
        }

        if (input.type === "video") {
            searchUrl.searchParams.append("videoCategoryId", MUSIC_VIDEO_CATEGORY_ID);
            searchUrl.searchParams.append("videoEmbeddable", "true");
        }

        const requestParams: Record<string, string | number | null> = {
            part: "snippet",
            q: input.query,
            type: input.type,
            maxResults: Math.min(maxResultsPerPage, target - items.length),
            pageToken: pageToken ?? null,
            regionCode: input.regionCode ?? null,
            relevanceLanguage: input.relevanceLanguage ?? null,
            videoCategoryId: input.type === "video" ? MUSIC_VIDEO_CATEGORY_ID : null,
            videoEmbeddable: input.type === "video" ? "true" : null,
        };

        logger.info("YouTube API request", {
            integration: "youtube",
            endpoint: "/youtube/v3/search",
            params: requestParams,
        });

        let searchRes: Response;
        try {
            searchRes = await fetch(searchUrl.toString());
        } catch (error) {
            const failure: YouTubeFailure = {
                code: "YOUTUBE_REQUEST_FAILED",
                endpoint: "/youtube/v3/search",
                params: requestParams,
                message: error instanceof Error ? error.message : String(error),
            };
            logger.warn("YouTube API request failed", {
                integration: "youtube",
                code: failure.code,
                endpoint: failure.endpoint,
                params: failure.params,
                errorMessage: failure.message,
            });
            input.onFailure?.(failure);
            break;
        }

        if (!searchRes.ok) {
            const rawBody = await searchRes.text();
            const parsedError = parseYouTubeApiError(rawBody);
            const failureCode: YouTubeFailureCode = parsedError.reason === "quotaExceeded"
                ? "YOUTUBE_QUOTA_EXCEEDED"
                : "YOUTUBE_SEARCH_FAILED";
            const failure: YouTubeFailure = {
                code: failureCode,
                endpoint: "/youtube/v3/search",
                params: requestParams,
                status: searchRes.status,
                reason: parsedError.reason,
                message: parsedError.message,
            };

            logger.warn("YouTube API request returned non-OK status", {
                integration: "youtube",
                code: failure.code,
                endpoint: failure.endpoint,
                params: failure.params,
                httpStatus: failure.status,
                errorReason: failure.reason ?? null,
                errorMessage: failure.message ?? null,
                errorDetail: parsedError.detail ?? null,
            });

            if (failure.code === "YOUTUBE_QUOTA_EXCEEDED") {
                markYouTubeQuotaExceeded("api_quota_exceeded");
                const quotaKey = buildTodayQuotaKey();
                await redis.set(quotaKey, QUOTA_LOCK_USAGE);
                await redis.expire(quotaKey, secondsUntilEndOfUtcDay());
            }

            input.onFailure?.(failure);
            break;
        }

        const searchData = await searchRes.json() as YoutubeSearchResponse;
        const batch = searchData.items ?? [];
        if (batch.length === 0) break;
        items.push(...batch);

        if (!searchData.nextPageToken) break;
        pageToken = searchData.nextPageToken;
    }

    return items.slice(0, target);
}

export async function searchYouTubeVideos({
    query,
    limit = 5,
    types = ["track"],
    homeMarket,
    compareMarkets,
    regionCode,
    relevanceLanguage,
}: YouTubeMusicSearchInput): Promise<NormalizedReleaseVariant[]> {
    const apiKey = getYouTubeApiKey();

    if (!apiKey) {
        logger.warn("YouTube integration disabled", {
            integration: "youtube",
            code: "YOUTUBE_API_KEY_MISSING",
            query,
        });
        return [];
    }

    const effectiveTypes = Array.from(new Set(types.filter((type) => type === "track" || type === "artist")));
    const fallbackTypes = effectiveTypes.length > 0 ? effectiveTypes : (["track"] as YouTubeMusicSearchType[]);
    const normalizedQuery = normalizeSearchCacheQuery(query);
    const sanitizedLimit = Math.max(1, Math.floor(limit));
    const normalizedRegionCode = normalizeMarketCode(regionCode ?? homeMarket);
    const normalizedRelevanceLanguage = normalizeLanguageCode(relevanceLanguage);
    const cacheContext: YouTubeSearchCacheContext = {
        normalizedQuery,
        limit: sanitizedLimit,
        types: fallbackTypes,
        homeMarket: normalizeMarketCode(homeMarket),
        compareMarkets: normalizeCompareMarkets(compareMarkets),
        regionCode: normalizedRegionCode,
        relevanceLanguage: normalizedRelevanceLanguage,
    };
    const cacheKey = buildSearchCacheKey(cacheContext);
    const negativeCacheKey = buildNegativeCacheKey(cacheContext);
    const cachedResult = await redis.get(cacheKey);

    if (cachedResult) {
        try {
            const parsed = JSON.parse(cachedResult) as NormalizedReleaseVariant[];
            markYouTubeCache("hit", cacheContext);
            logger.info("YouTube search cache hit", {
                ...buildCacheLogContext(cacheContext),
                cacheKey,
            });
            return stampSearchMeta(parsed, { dataSource: "cache" });
        } catch {
            logger.warn("YouTube search cache parse failed", {
                ...buildCacheLogContext(cacheContext),
                cacheKey,
            });
        }
    }
    markYouTubeCache("miss", cacheContext);
    logger.info("YouTube search cache miss", {
        ...buildCacheLogContext(cacheContext),
        cacheKey,
    });

    const negativeCachedResult = await redis.get(negativeCacheKey);
    if (negativeCachedResult) {
        const degradedReason = parseNegativeCacheDegradedReason(negativeCachedResult) ?? "YOUTUBE_NEGATIVE_CACHE_HIT";
        markYouTubeNegativeCacheUsed(cacheContext);
        logger.warn("YouTube negative cache hit, using DB fallback", {
            ...buildCacheLogContext(cacheContext),
            negativeCacheKey,
        });

        const fallback = await searchYouTubeVariantsFromDb(query, sanitizedLimit);
        markYouTubeDbFallbackUsed({
            trigger: "negative_cache",
            context: cacheContext,
            resultCount: fallback.length,
        });
        logger.warn("YouTube DB fallback used", {
            ...buildCacheLogContext(cacheContext),
            trigger: "negative_cache",
            fallbackUsed: true,
            fallbackCount: fallback.length,
            degradedReason,
        });
        if (fallback.length > 0) {
            const fallbackWithMeta = stampSearchMeta(fallback, {
                dataSource: "db_fallback",
                degradedReason,
            });
            await redis.setex(cacheKey, SEARCH_CACHE_TTL_SECONDS, JSON.stringify(fallbackWithMeta));
            return fallbackWithMeta;
        }
        return [];
    }

    const wantsTracks = fallbackTypes.includes("track");
    const wantsArtists = fallbackTypes.includes("artist");
    const trackLimit = wantsTracks && wantsArtists ? Math.max(1, Math.ceil(sanitizedLimit * 0.7)) : sanitizedLimit;
    const artistLimit = wantsTracks && wantsArtists ? Math.max(1, sanitizedLimit - trackLimit) : sanitizedLimit;
    const failureRef: { current: YouTubeFailure | null } = { current: null };
    const captureFailure = (failure: YouTubeFailure) => {
        failureRef.current = failure;
    };

    const [trackItems, artistItems] = await Promise.all([
        wantsTracks
            ? fetchReleaseTrackItems(
                query,
                trackLimit,
                normalizedRegionCode !== "NA" ? normalizedRegionCode : undefined,
                normalizedRelevanceLanguage !== "none" ? normalizedRelevanceLanguage : undefined,
                captureFailure
            )
            : Promise.resolve([]),
        wantsArtists
            ? fetchYouTubeSearchItems({
                query,
                type: "channel",
                limit: artistLimit,
                regionCode: normalizedRegionCode !== "NA" ? normalizedRegionCode : undefined,
                relevanceLanguage: normalizedRelevanceLanguage !== "none" ? normalizedRelevanceLanguage : undefined,
                onFailure: captureFailure,
            })
            : Promise.resolve([]),
    ]);

    const failureContext = failureRef.current;
    if (failureContext && isQuotaBlockingFailure(failureContext.code)) {
        await setNegativeCacheForFailure({
            failure: failureContext,
            context: cacheContext,
            negativeCacheKey,
        });
    }

    if (trackItems.length === 0 && artistItems.length === 0) {
        if (shouldUseDbFallback(failureContext)) {
            const fallback = await searchYouTubeVariantsFromDb(query, sanitizedLimit);
            markYouTubeDbFallbackUsed({
                trigger: "api_degraded",
                context: cacheContext,
                resultCount: fallback.length,
            });
            logger.warn("YouTube DB fallback used", {
                ...buildCacheLogContext(cacheContext),
                trigger: "api_degraded",
                fallbackUsed: true,
                fallbackCount: fallback.length,
                failureCode: failureContext?.code ?? null,
                failureStatus: failureContext?.status ?? null,
                failureReason: failureContext?.reason ?? null,
            });
            if (fallback.length > 0) {
                const degradedReason = failureContext?.code
                    ?? failureContext?.reason
                    ?? "YOUTUBE_API_DEGRADED";
                const fallbackWithMeta = stampSearchMeta(fallback, {
                    dataSource: "db_fallback",
                    degradedReason,
                });
                logger.warn("YouTube API degraded, using DB fallback variants", {
                    integration: "youtube",
                    query,
                    limit,
                    fallbackCount: fallback.length,
                    failureCode: failureContext?.code ?? null,
                    failureStatus: failureContext?.status ?? null,
                    failureReason: failureContext?.reason ?? null,
                    failureMessage: failureContext?.message ?? null,
                    fallbackUsed: true,
                });
                await redis.setex(cacheKey, SEARCH_CACHE_TTL_SECONDS, JSON.stringify(fallbackWithMeta));
                return fallbackWithMeta;
            }
        }

        if (failureContext) {
            logger.warn("YouTube search returned empty result set", {
                integration: "youtube",
                query,
                limit,
                failureCode: failureContext.code,
                failureStatus: failureContext.status ?? null,
                failureReason: failureContext.reason ?? null,
                failureMessage: failureContext.message ?? null,
                endpoint: failureContext.endpoint,
                params: failureContext.params,
            });
        }

        if (!failureContext || !isQuotaBlockingFailure(failureContext.code)) {
            await redis.setex(
                cacheKey,
                failureContext ? EMPTY_RESULT_CACHE_TTL_ON_FAILURE : SEARCH_CACHE_TTL_SECONDS,
                JSON.stringify([])
            );
        }
        return [];
    }

    const ids = trackItems
        .map((item) => item.id?.videoId)
        .filter((id): id is string => Boolean(id));

    const videoIds = ids.join(",");
    const canEnrich = await incrementQuotaUsage(1);
    const durationMap: Record<string, string> = {};

    if (canEnrich && videoIds) {
        const videoUrl = new URL("https://www.googleapis.com/youtube/v3/videos");
        videoUrl.searchParams.append("part", "contentDetails");
        videoUrl.searchParams.append("id", videoIds);
        videoUrl.searchParams.append("key", apiKey);
        const requestParams: Record<string, string | number | null> = {
            part: "contentDetails",
            id: videoIds.split(",").length,
        };

        logger.info("YouTube API request", {
            integration: "youtube",
            endpoint: "/youtube/v3/videos",
            params: requestParams,
        });

        try {
            const videoRes = await fetch(videoUrl.toString());
            if (videoRes.ok) {
                const videoData = await videoRes.json() as YoutubeVideosResponse;
                videoData.items?.forEach((video) => {
                    if (video.contentDetails?.duration) {
                        durationMap[video.id] = video.contentDetails.duration;
                    }
                });
            } else {
                const rawBody = await videoRes.text();
                const parsedError = parseYouTubeApiError(rawBody);
                const code = parsedError.reason === "quotaExceeded" ? "YOUTUBE_QUOTA_EXCEEDED" : "YOUTUBE_VIDEOS_FAILED";
                if (code === "YOUTUBE_QUOTA_EXCEEDED") {
                    markYouTubeQuotaExceeded("api_quota_exceeded");
                }
                logger.warn("YouTube videos enrichment request failed", {
                    integration: "youtube",
                    code,
                    endpoint: "/youtube/v3/videos",
                    params: requestParams,
                    httpStatus: videoRes.status,
                    errorReason: parsedError.reason ?? null,
                    errorMessage: parsedError.message ?? null,
                });
            }
        } catch (error) {
            logger.warn("YouTube videos enrichment request threw error", {
                integration: "youtube",
                code: "YOUTUBE_REQUEST_FAILED",
                endpoint: "/youtube/v3/videos",
                params: requestParams,
                errorMessage: error instanceof Error ? error.message : String(error),
            });
        }
    }

    const trackVariants: NormalizedReleaseVariant[] = trackItems
        .map((item) => {
            const videoId = item.id?.videoId;
            if (!videoId) return null;

            const durationMs = durationMap[videoId] ? parseIsoDuration(durationMap[videoId]) : undefined;
            if (durationMs && (durationMs < TRACK_MIN_DURATION_MS || durationMs > TRACK_MAX_DURATION_MS)) {
                return null;
            }

            return {
                sourceProvider: "youtube",
                sourceId: videoId,
                provider: "youtube",
                providerId: videoId,
                externalUrl: `https://music.youtube.com/watch?v=${videoId}`,
                isPlayable: false,
                url: `https://music.youtube.com/watch?v=${videoId}`,
                embedUrl: `https://www.youtube.com/embed/${videoId}?autoplay=0`,
                previewUrl: null,
                previewKind: "EMBED_IFRAME",
                title: item.snippet?.title || "Unknown Title",
                artist: buildTrackArtistFromSnippet(item.snippet?.channelTitle, item.snippet?.title),
                coverUrl: item.snippet?.thumbnails?.high?.url || item.snippet?.thumbnails?.default?.url || null,
                durationMs,
                releaseType: "track",
            } as NormalizedReleaseVariant;
        })
        .filter((row): row is NormalizedReleaseVariant => Boolean(row));

    const artistVariants: NormalizedReleaseVariant[] = artistItems
        .map((item) => {
            const channelId = item.id?.channelId || item.snippet?.channelId;
            if (!channelId) return null;

            const artistName = normalizeArtistName(item.snippet?.channelTitle);

            return {
                sourceProvider: "youtube",
                sourceId: channelId,
                provider: "youtube",
                providerId: channelId,
                externalUrl: `https://music.youtube.com/channel/${channelId}`,
                isPlayable: false,
                url: `https://music.youtube.com/channel/${channelId}`,
                embedUrl: null,
                previewUrl: null,
                previewKind: "NONE",
                title: artistName,
                artist: artistName,
                coverUrl: item.snippet?.thumbnails?.high?.url || item.snippet?.thumbnails?.default?.url || null,
                releaseType: "artist",
            } as NormalizedReleaseVariant;
        })
        .filter((row): row is NormalizedReleaseVariant => Boolean(row));

    const normalized = stampSearchMeta(
        [...trackVariants, ...artistVariants].slice(0, sanitizedLimit),
        { dataSource: "live" }
    );

    await redis.setex(cacheKey, SEARCH_CACHE_TTL_SECONDS, JSON.stringify(normalized));

    return normalized;
}
