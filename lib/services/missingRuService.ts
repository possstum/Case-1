import { Prisma } from "@prisma/client";
import { AvailabilityStatus, CatalogProvider, ReleaseItem } from "@/lib/contracts/domain";
import { logger } from "@/lib/observability/logger";
import { prisma } from "@/lib/prisma";
import { getChartsReleases, getOutsideHomeNewFeed } from "@/lib/services/discoveryService";
import { performSearch } from "@/lib/services/searchService";
import { getEnabledCatalogProviders, getEnabledCatalogSourcesQueryValue } from "@/lib/config/runtimeEnv";
import { expandQueryVariants, fuzzyScore, normalizeText, TEXT_FUZZY_THRESHOLDS } from "@/lib/search/text";

export type MissingPlatform = "spotify" | "youtube_music" | "apple_music" | "yandex_music";
export type MissingRuSortBy = "rating" | "release_date" | "popularity" | "spotify" | "youtube" | "apple" | "yandex";
export type MissingRuSortOrder = "asc" | "desc";
export type MissingRuMode = "default" | "search";
export type MissingRuPlatformEvidence = "confirmed" | "policy" | "unknown";
export type MissingRuEvidenceMode = "confirmed" | "policy" | "mixed";
export type MissingRuEvidenceFilter = "confirmed" | "policy" | "all";
export type MissingRuPolicyConfidence = "HIGH" | "MEDIUM";
export type MissingRuPolicyConfidenceFilter = "high" | "medium" | "all";

export interface MissingRuPlatformSnapshot {
    available: boolean;
    available_in_ru: boolean;
    available_in_compare: boolean;
    score: number;
    isTop: boolean;
    isNew: boolean;
    evidence: MissingRuPlatformEvidence;
    evidenceReason: string | null;
}

export interface MissingRuScoreExplain {
    totalScore: number;
    scoreByPlatform: {
        spotify: number;
        youtube_music: number;
        apple_music: number;
        yandex_music: number;
    };
    features: {
        freshness: number;
        platformsCount: number;
        missingPlatformsCount: number;
        compareAvailabilityRatio: number;
        missingSignal: number;
        trendScore: number;
    };
    weightBreakdown: {
        spotify: number;
        youtube: number;
        apple: number;
        yandex: number;
    };
}

export interface MissingRuRelease {
    id: string;
    artist: string;
    title: string;
    release_date: string;
    cover: string | null;
    genres: string[];
    platforms: {
        spotify: MissingRuPlatformSnapshot;
        youtube_music: MissingRuPlatformSnapshot;
        apple_music: MissingRuPlatformSnapshot;
        yandex_music: MissingRuPlatformSnapshot;
    };
    missing_platforms: MissingPlatform[];
    total_score: number;
    is_top: boolean;
    is_new: boolean;
    evidenceSummary: MissingRuEvidenceMode;
    policyConfidence?: MissingRuPolicyConfidence | null;
    explain: MissingRuScoreExplain;
}

export interface MissingRuQuery {
    homeMarket: string;
    compareMarkets: string[];
    includePolicy: boolean;
    includePolicyMedium: boolean;
    policyConfidence: MissingRuPolicyConfidenceFilter;
    evidenceMode: MissingRuEvidenceFilter;
    platform?: MissingPlatform;
    dateFrom?: Date;
    dateTo?: Date;
    popularityMin?: number;
    popularityMax?: number;
    artist?: string;
    genre?: string;
    sortBy: MissingRuSortBy;
    sortOrder: MissingRuSortOrder;
    limit: number;
    offset: number;
}

export interface MissingRuResponse {
    mode: MissingRuMode;
    evidenceMode: MissingRuEvidenceMode;
    source?: "index" | "live";
    items: MissingRuRelease[];
    meta: {
        total: number;
        offset: number;
        limit: number;
        totalConfirmed: number;
        totalPolicy: number;
        totalAll: number;
        policyConfidenceBreakdown: Record<MissingRuPolicyConfidence, number>;
    };
    releases: MissingRuRelease[];
    total: number;
    limit: number;
    offset: number;
    has_more: boolean;
    debug?: MissingRuDebugInfo;
}

export interface MissingRuDebugInfo {
    mode: MissingRuMode;
    candidates_loaded: number;
    candidate_variants: number;
    stage_with_variants: number;
    stage_missing_in_ru: number;
    stage_platform_filter: number;
    stage_popularity_filter: number;
    stage_date_filter: number;
    stage_artist_filter: number;
    stage_genre_filter: number;
    stage_final: number;
    total_after_filters: number;
    returned: number;
    offset: number;
    limit: number;
}

type QueryValue = string | string[] | undefined;

type CachedAvailabilityEntry = {
    status: AvailabilityStatus;
    reason: string | null;
};

type AvailabilityEvidenceEntry = {
    status: AvailabilityStatus;
    evidence: MissingRuPlatformEvidence;
    reason: string | null;
};

type CandidateVariant = {
    provider: CatalogProvider;
    providerId: string;
    isPlayable: boolean;
};

type CandidateRelease = {
    id: string;
    title: string;
    artist: string;
    coverUrl: string | null;
    releaseDate: Date | null;
    createdAt: Date;
    missingSignal: number;
    variants: CandidateVariant[];
    isTopSignal: boolean;
    isNewSignal: boolean;
};

type ReleaseVariantRow = {
    sourceProvider: string;
    sourceId: string;
    provider: string | null;
    providerId: string | null;
    isPlayable: boolean;
};

type ReleaseRow = {
    id: string;
    title: string;
    artist: string;
    coverUrl: string | null;
    release: Date | null;
    createdAt: Date;
    variants: ReleaseVariantRow[];
};

type MissingRow = {
    score: number;
    releaseItem: ReleaseRow;
};

type MissingIndexRow = {
    score: number;
    evidenceMode: string;
    evidenceReason: string | null;
    policyConfidence?: string | null;
    releaseItem: ReleaseRow;
    missingPlatforms: string[];
};

const DEFAULT_HOME_MARKET = "RU";
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const DEFAULT_COMPARE_MARKETS = ["US", "GB", "DE"] as const;
const DEFAULT_SORT_BY: MissingRuSortBy = "rating";
const DEFAULT_SORT_ORDER: MissingRuSortOrder = "desc";
const DEFAULT_NEW_WINDOW_DAYS = 30;

const SEARCH_BATCH_SIZE = 120;
const MAX_SEARCH_SCAN_ROWS = 2_000;
const DEFAULT_SEED_MIN = 120;
const DEFAULT_SEED_MAX = 600;
const DEFAULT_DISCOVERY_LIMIT = 50;
const ENABLE_YANDEX_HOME_GAP_FALLBACK = process.env.MISSING_RU_YANDEX_HOME_GAP_MODE !== "0";
const ENABLE_LIVE_ARTIST_SEARCH =
    process.env.NODE_ENV !== "test"
    && process.env.MISSING_RU_LIVE_SEARCH_ENABLED !== "0";
const ENABLE_STRICT_ARTIST_SOURCE_MODE = process.env.MISSING_RU_ARTIST_STRICT_SOURCE_MODE !== "0";
const LIVE_ARTIST_SEARCH_LIMIT = 120;
const LIVE_ARTIST_SEARCH_MAX_LIMIT = 300;

const PROVIDER_TO_PLATFORM: Record<CatalogProvider, MissingPlatform> = {
    spotify: "spotify",
    youtube: "youtube_music",
    apple_music: "apple_music",
    yandex: "yandex_music",
};

const PLATFORM_TO_PROVIDER: Record<MissingPlatform, CatalogProvider> = {
    spotify: "spotify",
    youtube_music: "youtube",
    apple_music: "apple_music",
    yandex_music: "yandex",
};

const ALL_MISSING_PLATFORMS: MissingPlatform[] = [
    "spotify",
    "youtube_music",
    "apple_music",
    "yandex_music",
];

function isMissingIndexPrimaryEnabled(): boolean {
    const envValue = process.env.MISSING_RU_INDEX_PRIMARY_ENABLED;
    if (envValue === "0") return false;
    if (envValue === "1") return true;

    return process.env.NODE_ENV !== "test";
}

function isMissingLivePipelineEnabled(): boolean {
    return process.env.MISSING_RU_LIVE_PIPELINE_ENABLED === "1";
}

function getEnabledMissingPlatforms(): MissingPlatform[] {
    const enabledProviders = new Set(getEnabledCatalogProviders());
    return ALL_MISSING_PLATFORMS.filter((platform) => enabledProviders.has(PLATFORM_TO_PROVIDER[platform]));
}

function isMissingPlatformEnabled(platform: MissingPlatform): boolean {
    return getEnabledMissingPlatforms().includes(platform);
}

const TOTAL_SCORE_WEIGHTS = (() => {
    const spotify = parseEnvWeight("MISSING_RU_WEIGHT_SPOTIFY", 0.35);
    const youtube = parseEnvWeight("MISSING_RU_WEIGHT_YOUTUBE", 0.25);
    const apple = parseEnvWeight("MISSING_RU_WEIGHT_APPLE", 0.25);
    const yandex = parseEnvWeight("MISSING_RU_WEIGHT_YANDEX", 0.15);
    const enabledPlatforms = new Set(getEnabledMissingPlatforms());
    const activeWeights = {
        spotify: enabledPlatforms.has("spotify") ? spotify : 0,
        youtube: enabledPlatforms.has("youtube_music") ? youtube : 0,
        apple: enabledPlatforms.has("apple_music") ? apple : 0,
        yandex: enabledPlatforms.has("yandex_music") ? yandex : 0,
    };
    const sum = activeWeights.spotify + activeWeights.youtube + activeWeights.apple + activeWeights.yandex || 1;

    return {
        spotify: activeWeights.spotify / sum,
        youtube: activeWeights.youtube / sum,
        apple: activeWeights.apple / sum,
        yandex: activeWeights.yandex / sum,
    };
})();

function parseEnvWeight(key: string, fallback: number): number {
    const raw = process.env[key];
    if (!raw) return fallback;

    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return fallback;
    return parsed;
}

function takeFirst(value: QueryValue): string | undefined {
    if (Array.isArray(value)) return value[0];
    return value;
}

function normalizeMarket(value: string | undefined, fallback: string): string {
    const normalized = value?.trim().toUpperCase();
    if (!normalized || normalized.length !== 2) return fallback;
    return normalized;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
    if (!value) return fallback;

    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) return fallback;

    return Math.floor(parsed);
}

function parseOptionalNumber(value: string | undefined, min: number, max: number): number | undefined {
    if (!value) return undefined;

    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return undefined;

    return clamp(parsed, min, max);
}

function parseDotDate(value: string): Date | undefined {
    const match = value.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
    if (!match) return undefined;

    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);

    if (!Number.isInteger(day) || !Number.isInteger(month) || !Number.isInteger(year)) return undefined;
    if (month < 1 || month > 12) return undefined;
    if (day < 1 || day > 31) return undefined;

    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
        parsed.getUTCFullYear() !== year
        || parsed.getUTCMonth() !== month - 1
        || parsed.getUTCDate() !== day
    ) {
        return undefined;
    }

    return parsed;
}

function parseDate(value: string | undefined): Date | undefined {
    if (!value) return undefined;

    const trimmed = value.trim();
    if (!trimmed) return undefined;

    const dotDate = parseDotDate(trimmed);
    if (dotDate) return dotDate;

    const isoDateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoDateOnly) {
        const year = Number(isoDateOnly[1]);
        const month = Number(isoDateOnly[2]);
        const day = Number(isoDateOnly[3]);

        const parsed = new Date(Date.UTC(year, month - 1, day));
        if (
            parsed.getUTCFullYear() !== year
            || parsed.getUTCMonth() !== month - 1
            || parsed.getUTCDate() !== day
        ) {
            return undefined;
        }

        return parsed;
    }

    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return undefined;
    return parsed;
}

function parseCompareMarkets(value: string | undefined): string[] {
    if (!value) return [...DEFAULT_COMPARE_MARKETS];

    const parsed = value
        .split(",")
        .map((market) => market.trim().toUpperCase())
        .filter((market) => market.length === 2);

    if (parsed.length === 0) return [...DEFAULT_COMPARE_MARKETS];

    const unique = Array.from(new Set(parsed));
    return unique;
}

function parsePlatform(value: string | undefined): MissingPlatform | undefined {
    if (!value) return undefined;
    const normalized = value.trim().toLowerCase();

    let parsed: MissingPlatform | undefined;
    if (normalized === "spotify") parsed = "spotify";
    if (normalized === "youtube_music" || normalized === "youtube") parsed = "youtube_music";
    if (normalized === "apple_music" || normalized === "apple") parsed = "apple_music";
    if (normalized === "yandex_music" || normalized === "yandex") parsed = "yandex_music";

    if (!parsed) return undefined;
    return isMissingPlatformEnabled(parsed) ? parsed : undefined;
}

function parseSortBy(value: string | undefined): MissingRuSortBy {
    if (!value) return DEFAULT_SORT_BY;

    let parsed: MissingRuSortBy;
    switch (value.trim().toLowerCase()) {
        case "release_date":
            parsed = "release_date";
            break;
        case "popularity":
            parsed = "popularity";
            break;
        case "spotify":
            parsed = "spotify";
            break;
        case "youtube":
        case "youtube_music":
            parsed = "youtube";
            break;
        case "apple":
        case "apple_music":
            parsed = "apple";
            break;
        case "yandex":
        case "yandex_music":
            parsed = "yandex";
            break;
        case "rating":
        default:
            parsed = "rating";
            break;
    }

    if (parsed === "spotify" && !isMissingPlatformEnabled("spotify")) return "rating";
    if (parsed === "youtube" && !isMissingPlatformEnabled("youtube_music")) return "rating";
    if (parsed === "apple" && !isMissingPlatformEnabled("apple_music")) return "rating";
    if (parsed === "yandex" && !isMissingPlatformEnabled("yandex_music")) return "rating";

    return parsed;
}

function resolveSortByForEnabled(sortBy: MissingRuSortBy): MissingRuSortBy {
    if (sortBy === "spotify" && !isMissingPlatformEnabled("spotify")) return "rating";
    if (sortBy === "youtube" && !isMissingPlatformEnabled("youtube_music")) return "rating";
    if (sortBy === "apple" && !isMissingPlatformEnabled("apple_music")) return "rating";
    if (sortBy === "yandex" && !isMissingPlatformEnabled("yandex_music")) return "rating";
    return sortBy;
}

function normalizeQueryToEnabledSources(query: MissingRuQuery): MissingRuQuery {
    const platform = query.platform && isMissingPlatformEnabled(query.platform)
        ? query.platform
        : undefined;
    const sortBy = resolveSortByForEnabled(query.sortBy);

    return {
        ...query,
        platform,
        sortBy,
    }
}

function parseSortOrder(value: string | undefined): MissingRuSortOrder {
    if (!value) return DEFAULT_SORT_ORDER;
    return value.trim().toLowerCase() === "asc" ? "asc" : "desc";
}

function parseBooleanFlag(value: string | undefined, fallback: boolean): boolean {
    if (!value) return fallback;
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "off"].includes(normalized)) return false;
    return fallback;
}

function parseEvidenceModeFilter(
    value: string | undefined,
    includePolicy: boolean
): MissingRuEvidenceFilter {
    const normalized = value?.trim().toLowerCase();
    if (normalized === "confirmed" || normalized === "policy" || normalized === "all") {
        return normalized;
    }

    return includePolicy ? "all" : "confirmed";
}

function parsePolicyConfidenceFilter(
    value: string | undefined,
    includePolicyMedium: boolean
): MissingRuPolicyConfidenceFilter {
    const normalized = value?.trim().toLowerCase();
    if (normalized === "high" || normalized === "medium" || normalized === "all") {
        return normalized;
    }

    return includePolicyMedium ? "all" : "high";
}

function normalizePolicyConfidence(value: string | null | undefined): MissingRuPolicyConfidence | null {
    if (value === "HIGH" || value === "MEDIUM") {
        return value;
    }

    return null;
}

function applyMissingEvidenceWhere(input: {
    where: Prisma.MissingInMarketWhereInput;
    evidenceMode: MissingRuEvidenceFilter;
    policyConfidence: MissingRuPolicyConfidenceFilter;
}): void {
    const { where, evidenceMode, policyConfidence } = input;

    const policyWhere: Prisma.MissingInMarketWhereInput = policyConfidence === "all"
        ? { evidenceMode: "policy" }
        : policyConfidence === "medium"
            ? { evidenceMode: "policy", policyConfidence: "MEDIUM" }
            : {
                evidenceMode: "policy",
                OR: [
                    { policyConfidence: "HIGH" },
                    { policyConfidence: null },
                ],
            };

    if (evidenceMode === "confirmed") {
        where.evidenceMode = {
            in: ["confirmed", "mixed"],
        };
        return;
    }

    if (evidenceMode === "policy") {
        Object.assign(where, policyWhere);
        return;
    }

    if (policyConfidence === "all") {
        return;
    }

    where.OR = [
        {
            evidenceMode: {
                in: ["confirmed", "mixed"],
            },
        },
        policyWhere,
    ];
}

function normalizeStringFilter(value: string | undefined): string | undefined {
    if (!value) return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeSearchToken(value: string): string {
    return normalizeText(value);
}

const ARTIST_ALIAS_GROUPS: string[][] = [];
const ARTIST_MIN_SCORE_STRICT = TEXT_FUZZY_THRESHOLDS.MIN_SCORE_STRICT;
const ARTIST_MIN_SCORE_FALLBACK = TEXT_FUZZY_THRESHOLDS.MIN_SCORE_FALLBACK;
const MAX_ARTIST_TERM_VARIANTS = 24;

function normalizeDbSearchToken(value: string): string {
    return value
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function expandArtistSearchTerms(
    value: string,
    options: { includeAliases?: boolean; aliases?: string[][] } = {}
): string[] {
    const includeAliases = options.includeAliases ?? true;
    const aliases = includeAliases
        ? (options.aliases ?? ARTIST_ALIAS_GROUPS)
        : [];

    return expandQueryVariants(value, {
        aliases,
        includeKeyboardLayout: true,
        maxVariants: MAX_ARTIST_TERM_VARIANTS,
    })
        .map(normalizeSearchToken)
        .filter(Boolean);
}

function expandCyrillicYoVariants(value: string): string[] {
    const normalized = normalizeDbSearchToken(value);
    if (!normalized) return [];
    if (!/[\u0400-\u04FF]/.test(normalized)) return [normalized];

    return Array.from(new Set([
        normalized,
        normalized.replace(/\u0451/g, "\u0435"),
        normalized.replace(/\u0435/g, "\u0451"),
    ]))
        .map(normalizeDbSearchToken)
        .filter(Boolean);
}

function matchesTermByBoundary(haystack: string, needle: string): boolean {
    if (!haystack || !needle) return false;

    const haystackTokens = haystack.split(" ").filter(Boolean);
    const needleTokens = needle.split(" ").filter(Boolean);
    if (needleTokens.length === 0) return false;
    if (needleTokens.length === 1) return haystackTokens.includes(needleTokens[0]);

    const haystackJoined = haystackTokens.join(" ");
    return haystackJoined === needle
        || haystackJoined.startsWith(`${needle} `)
        || haystackJoined.endsWith(` ${needle}`)
        || haystackJoined.includes(` ${needle} `);
}

function buildArtistVariants(artist: string): string[] {
    return expandQueryVariants(artist, {
        includeKeyboardLayout: true,
        maxVariants: MAX_ARTIST_TERM_VARIANTS,
    })
        .map(normalizeSearchToken)
        .filter(Boolean);
}

function matchesArtistFilter(artist: string, terms: string[]): boolean {
    if (terms.length === 0) return true;

    const variants = buildArtistVariants(artist);
    const tokens = Array.from(new Set(variants.flatMap((value) => value.split(" ").filter(Boolean))));

    return terms.some((rawTerm) => {
        const term = normalizeSearchToken(rawTerm);
        if (!term) return false;

        if (variants.some((variant) => matchesTermByBoundary(variant, term))) return true;
        if (variants.some((variant) => fuzzyScore(term, variant) >= ARTIST_MIN_SCORE_FALLBACK)) return true;
        return tokens.some((token) => fuzzyScore(term, token) >= ARTIST_MIN_SCORE_STRICT);
    });
}

function matchesArtistFilterStrict(artist: string, terms: string[]): boolean {
    if (terms.length === 0) return true;

    const variants = buildArtistVariants(artist);

    return terms.some((rawTerm) => {
        const term = normalizeSearchToken(rawTerm);
        if (!term) return false;

        return variants.some((variant) =>
            matchesTermByBoundary(variant, term)
            || fuzzyScore(term, variant) >= ARTIST_MIN_SCORE_STRICT
        );
    });
}

function normalizeMarketSet(markets: string[]): string[] {
    return Array.from(new Set(markets.map((market) => market.toUpperCase()))).sort();
}

function isSameMarketSet(left: string[], right: readonly string[]): boolean {
    const leftNorm = normalizeMarketSet(left);
    const rightNorm = normalizeMarketSet([...right]);

    if (leftNorm.length !== rightNorm.length) return false;

    for (let i = 0; i < leftNorm.length; i++) {
        if (leftNorm[i] !== rightNorm[i]) return false;
    }

    return true;
}

export function normalizeMissingRuQuery(raw: Record<string, QueryValue>): MissingRuQuery {
    const homeMarket = normalizeMarket(takeFirst(raw.homeMarket), DEFAULT_HOME_MARKET);
    const compareMarkets = parseCompareMarkets(takeFirst(raw.compareMarkets));
    const includePolicy = parseBooleanFlag(takeFirst(raw.includePolicy), true);
    const includePolicyMedium = parseBooleanFlag(takeFirst(raw.includePolicyMedium), false);
    const policyConfidence = parsePolicyConfidenceFilter(takeFirst(raw.policyConfidence), includePolicyMedium);
    const evidenceMode = parseEvidenceModeFilter(takeFirst(raw.evidenceMode), includePolicy);
    const platform = parsePlatform(takeFirst(raw.platform));
    const dateFrom = parseDate(takeFirst(raw.dateFrom));
    const dateTo = parseDate(takeFirst(raw.dateTo));
    const popularityMin = parseOptionalNumber(takeFirst(raw.popularityMin) ?? takeFirst(raw.popularity), 0, 100);
    const popularityMax = parseOptionalNumber(takeFirst(raw.popularityMax), 0, 100);
    const artist = normalizeStringFilter(takeFirst(raw.artist));
    const genre = normalizeStringFilter(takeFirst(raw.genre));
    const sortBy = parseSortBy(takeFirst(raw.sortBy));
    const sortOrder = parseSortOrder(takeFirst(raw.sortOrder));
    const limit = clamp(parsePositiveInt(takeFirst(raw.limit), DEFAULT_LIMIT), 1, MAX_LIMIT);
    const offset = Math.max(0, parsePositiveInt(takeFirst(raw.offset), 0));

    return normalizeQueryToEnabledSources({
        homeMarket,
        compareMarkets,
        includePolicy,
        includePolicyMedium,
        policyConfidence,
        evidenceMode,
        platform,
        dateFrom,
        dateTo,
        popularityMin,
        popularityMax,
        artist,
        genre,
        sortBy,
        sortOrder,
        limit,
        offset,
    });
}

export function detectMissingRuMode(query: MissingRuQuery): MissingRuMode {
    const hasSearchFilters = Boolean(
        query.artist
        || query.genre
        || query.platform
        || typeof query.popularityMin === "number"
        || typeof query.popularityMax === "number"
        || query.dateFrom
        || query.dateTo
    );

    if (hasSearchFilters) return "search";

    if (query.homeMarket.toUpperCase() !== DEFAULT_HOME_MARKET) return "search";

    if (!isSameMarketSet(query.compareMarkets, DEFAULT_COMPARE_MARKETS)) return "search";

    if (query.sortBy !== DEFAULT_SORT_BY || query.sortOrder !== DEFAULT_SORT_ORDER) return "search";

    return "default";
}

export function toMissingRuQueryParams(query: MissingRuQuery): Record<string, string> {
    const params: Record<string, string> = {
        homeMarket: query.homeMarket,
        compareMarkets: query.compareMarkets.join(","),
        includePolicy: String(query.includePolicy),
        includePolicyMedium: String(query.includePolicyMedium),
        policyConfidence: query.policyConfidence,
        evidenceMode: query.evidenceMode,
        sortBy: query.sortBy,
        sortOrder: query.sortOrder,
        limit: String(query.limit),
        offset: String(query.offset),
    };

    if (query.platform) params.platform = query.platform;
    if (query.artist) params.artist = query.artist;
    if (query.genre) params.genre = query.genre;
    if (typeof query.popularityMin === "number") params.popularityMin = String(query.popularityMin);
    if (typeof query.popularityMax === "number") params.popularityMax = String(query.popularityMax);
    if (query.dateFrom) params.dateFrom = formatDateInput(query.dateFrom);
    if (query.dateTo) params.dateTo = formatDateInput(query.dateTo);

    return params;
}

function formatDateInput(value: Date): string {
    return value.toISOString().slice(0, 10);
}

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

function roundScore(value: number): number {
    return Math.round(clamp(value, 0, 100) * 100) / 100;
}

function roundFeature(value: number): number {
    return Math.round(clamp(value, 0, 1) * 1000) / 1000;
}

function normalizeProvider(value: string | null | undefined): CatalogProvider | null {
    switch (value) {
        case "spotify":
        case "youtube":
        case "apple_music":
        case "yandex":
            return value;
        case "apple":
            return "apple_music";
        default:
            return null;
    }
}

function policyAvailability(provider: CatalogProvider, market: string): AvailabilityEvidenceEntry | null {
    const normalizedMarket = market.toUpperCase();

    if (provider === "spotify") {
        if (normalizedMarket === "RU") {
            return {
                status: "UNAVAILABLE",
                evidence: "policy",
                reason: "SPOTIFY_POLICY_NOT_OPERATING_IN_RU",
            };
        }

        return {
            status: "AVAILABLE",
            evidence: "policy",
            reason: "SPOTIFY_POLICY_AVAILABLE_OUTSIDE_RU",
        };
    }

    if (provider === "apple_music") {
        if (normalizedMarket === "RU") {
            return {
                status: "UNAVAILABLE",
                evidence: "policy",
                reason: "APPLE_MUSIC_POLICY_NOT_OPERATING_IN_RU",
            };
        }

        return {
            status: "AVAILABLE",
            evidence: "policy",
            reason: "APPLE_MUSIC_POLICY_AVAILABLE_OUTSIDE_RU",
        };
    }

    return null;
}

function availabilityMapKey(provider: CatalogProvider, providerId: string, market: string): string {
    return `${provider}:${providerId}:${market.toUpperCase()}`;
}

function normalizeAvailabilityStatus(value: string | null | undefined): AvailabilityStatus {
    if (value === "AVAILABLE" || value === "UNAVAILABLE" || value === "UNKNOWN") {
        return value;
    }

    return "UNKNOWN";
}

function normalizeAvailabilityForMissingRu(
    _provider: CatalogProvider,
    _market: string,
    status: AvailabilityStatus
): AvailabilityStatus {
    return status;
}

function isConfirmedReason(provider: CatalogProvider, reason: string | null): boolean {
    const normalized = (reason ?? "").toUpperCase();
    if (!normalized) return false;

    if (provider === "youtube") return normalized.startsWith("YOUTUBE_");
    if (provider === "spotify") return normalized.startsWith("SPOTIFY_");
    if (provider === "apple_music") return normalized.startsWith("APPLE_");
    if (provider === "yandex") return normalized.startsWith("YANDEX_");

    return false;
}

function evidencePriority(value: MissingRuPlatformEvidence): number {
    if (value === "confirmed") return 2;
    if (value === "policy") return 1;
    return 0;
}

function summaryPriority(value: MissingRuEvidenceMode): number {
    if (value === "confirmed") return 2;
    if (value === "mixed") return 1;
    return 0;
}

function summarizeEvidence(values: MissingRuPlatformEvidence[]): MissingRuEvidenceMode {
    const hasConfirmed = values.includes("confirmed");
    const hasPolicy = values.includes("policy");

    if (hasConfirmed && hasPolicy) return "mixed";
    if (hasConfirmed) return "confirmed";
    if (hasPolicy) return "policy";

    return "mixed";
}

function deriveEvidenceMode(items: MissingRuRelease[]): MissingRuEvidenceMode {
    const hasConfirmed = items.some((item) => item.evidenceSummary === "confirmed");
    const hasPolicy = items.some((item) => item.evidenceSummary === "policy");
    const hasMixed = items.some((item) => item.evidenceSummary === "mixed");

    if (hasMixed || (hasConfirmed && hasPolicy)) return "mixed";
    if (hasConfirmed) return "confirmed";
    if (hasPolicy) return "policy";

    return "mixed";
}

function filterItemsByEvidenceMode(
    items: MissingRuRelease[],
    evidenceMode: MissingRuEvidenceFilter,
    policyConfidence: MissingRuPolicyConfidenceFilter
): MissingRuRelease[] {
    const matchesPolicyConfidence = (item: MissingRuRelease) => {
        if (item.evidenceSummary !== "policy") return true;
        if (policyConfidence === "all") return true;
        const confidence = item.policyConfidence ?? "HIGH";
        return policyConfidence === "high"
            ? confidence === "HIGH"
            : confidence === "MEDIUM";
    };

    if (evidenceMode === "all") {
        return items.filter((item) =>
            item.evidenceSummary !== "policy" || matchesPolicyConfidence(item)
        );
    }
    if (evidenceMode === "policy") {
        return items.filter((item) => item.evidenceSummary === "policy" && matchesPolicyConfidence(item));
    }

    return items.filter((item) => item.evidenceSummary === "confirmed" || item.evidenceSummary === "mixed");
}

function countEvidenceTotals(items: MissingRuRelease[]): {
    totalConfirmed: number;
    totalPolicy: number;
    totalAll: number;
    policyConfidenceBreakdown: Record<MissingRuPolicyConfidence, number>;
} {
    const totalConfirmed = items.filter(
        (item) => item.evidenceSummary === "confirmed" || item.evidenceSummary === "mixed"
    ).length;
    const policyItems = items.filter((item) => item.evidenceSummary === "policy");
    const totalPolicy = policyItems.length;
    const totalAll = items.length;
    const policyConfidenceBreakdown: Record<MissingRuPolicyConfidence, number> = {
        HIGH: 0,
        MEDIUM: 0,
    };
    for (const item of policyItems) {
        const confidence = item.policyConfidence ?? "HIGH";
        policyConfidenceBreakdown[confidence] += 1;
    }

    return {
        totalConfirmed,
        totalPolicy,
        totalAll,
        policyConfidenceBreakdown,
    };
}

function resolveAvailabilityEvidence(input: {
    provider: CatalogProvider;
    providerId: string;
    market: string;
    availabilityCache: Map<string, CachedAvailabilityEntry>;
}): AvailabilityEvidenceEntry {
    const key = availabilityMapKey(input.provider, input.providerId, input.market);
    const cached = input.availabilityCache.get(key);

    if (cached) {
        return {
            status: cached.status,
            evidence: "confirmed",
            reason: cached.reason,
        };
    }

    const policy = policyAvailability(input.provider, input.market);
    if (policy) return policy;

    return {
        status: "UNKNOWN",
        evidence: "unknown",
        reason: null,
    };
}

function pickPlatformEvidence(signals: AvailabilityEvidenceEntry[]): MissingRuPlatformEvidence {
    let best: MissingRuPlatformEvidence = "unknown";

    for (const signal of signals) {
        if (evidencePriority(signal.evidence) > evidencePriority(best)) {
            best = signal.evidence;
        }
    }

    return best;
}

function pickEvidenceReason(signals: AvailabilityEvidenceEntry[], evidence: MissingRuPlatformEvidence): string | null {
    const matched = signals.find((signal) => signal.evidence === evidence && signal.reason);
    return matched?.reason ?? null;
}

function inferGenres(title: string, artist: string): string[] {
    const input = `${title} ${artist}`.toLowerCase();
    const genres = new Set<string>();

    if (/\b(rap|trap|hip[\s-]?hop|drill)\b/.test(input)) genres.add("hip-hop");
    if (/\b(rock|metal|punk|grunge)\b/.test(input)) genres.add("rock");
    if (/\b(pop|dance)\b/.test(input)) genres.add("pop");
    if (/\b(edm|house|techno|trance|dj|remix)\b/.test(input)) genres.add("electronic");
    if (/\b(rnb|soul|funk)\b/.test(input)) genres.add("rnb");
    if (/\b(jazz|blues)\b/.test(input)) genres.add("jazz");
    if (/\b(classic|orchestra|symphony)\b/.test(input)) genres.add("classical");

    return Array.from(genres);
}

function computePlatformScore(input: {
    platform: MissingPlatform;
    variantCount: number;
    isPlayable: boolean;
    freshness: number;
    availabilityRatio: number;
    missingInRu: boolean;
    missingSignal: number;
}): number {
    const playable = input.isPlayable ? 1 : 0;
    const presence = clamp(input.variantCount / 3, 0, 1);
    const missingBoost = input.missingInRu ? 1 : 0.35;
    const freshness = clamp(input.freshness, 0, 1);
    const availabilityRatio = clamp(input.availabilityRatio, 0, 1);
    const catalogSignal = clamp(input.missingSignal, 0, 1);

    if (input.platform === "spotify") {
        const streams = clamp(0.5 * freshness + 0.5 * availabilityRatio, 0, 1);
        const chartPositionScore = clamp(0.55 * missingBoost + 0.45 * catalogSignal, 0, 1);
        const saves = clamp(0.6 * presence + 0.4 * playable, 0, 1);
        return roundScore(100 * ((0.5 * streams) + (0.3 * chartPositionScore) + (0.2 * saves)));
    }

    if (input.platform === "youtube_music") {
        const views = clamp(0.55 * freshness + 0.45 * availabilityRatio, 0, 1);
        const likes = clamp(0.45 * presence + 0.55 * playable, 0, 1);
        const comments = clamp(0.5 * missingBoost + 0.5 * catalogSignal, 0, 1);
        return roundScore(100 * ((0.55 * views) + (0.3 * likes) + (0.15 * comments)));
    }

    if (input.platform === "apple_music") {
        const charts = clamp(0.6 * missingBoost + 0.4 * availabilityRatio, 0, 1);
        const playlists = clamp(0.5 * presence + 0.5 * freshness, 0, 1);
        const popularity = clamp(0.5 * playable + 0.5 * catalogSignal, 0, 1);
        return roundScore(100 * ((0.45 * charts) + (0.35 * playlists) + (0.2 * popularity)));
    }

    const likes = clamp(0.55 * presence + 0.45 * playable, 0, 1);
    const collections = clamp(0.45 * freshness + 0.55 * availabilityRatio, 0, 1);
    const charts = clamp(0.5 * missingBoost + 0.5 * catalogSignal, 0, 1);
    return roundScore(100 * ((0.45 * likes) + (0.35 * collections) + (0.2 * charts)));
}

function normalizeTotalScore(input: {
    spotify: number;
    youtube: number;
    apple: number;
    yandex: number;
}): number {
    const weighted =
        (input.spotify * TOTAL_SCORE_WEIGHTS.spotify)
        + (input.youtube * TOTAL_SCORE_WEIGHTS.youtube)
        + (input.apple * TOTAL_SCORE_WEIGHTS.apple)
        + (input.yandex * TOTAL_SCORE_WEIGHTS.yandex);

    return roundScore(weighted);
}

function scoreSortValue(release: MissingRuRelease, sortBy: MissingRuSortBy): number {
    switch (sortBy) {
        case "release_date":
            return Date.parse(release.release_date) || 0;
        case "spotify":
            return release.platforms.spotify.score;
        case "youtube":
            return release.platforms.youtube_music.score;
        case "apple":
            return release.platforms.apple_music.score;
        case "yandex":
            return release.platforms.yandex_music.score;
        case "popularity":
        case "rating":
        default:
            return release.total_score;
    }
}

function endOfDay(value: Date): Date {
    const result = new Date(value);
    result.setHours(23, 59, 59, 999);
    return result;
}

function mapVariantRowToCandidateVariant(variant: ReleaseVariantRow): CandidateVariant | null {
    const provider = normalizeProvider(variant.provider ?? variant.sourceProvider);
    const providerId = variant.providerId ?? variant.sourceId;

    if (!provider || !providerId) return null;

    return {
        provider,
        providerId,
        isPlayable: variant.isPlayable,
    };
}

function mapReleaseRowToCandidate(row: ReleaseRow, missingSignal: number): CandidateRelease {
    return {
        id: row.id,
        title: row.title,
        artist: row.artist,
        coverUrl: row.coverUrl,
        releaseDate: row.release,
        createdAt: row.createdAt,
        missingSignal: clamp(missingSignal, 0, 1),
        variants: row.variants
            .map(mapVariantRowToCandidateVariant)
            .filter((variant): variant is CandidateVariant => Boolean(variant)),
        isTopSignal: false,
        isNewSignal: false,
    };
}

function mapMissingRowToCandidate(row: MissingRow): CandidateRelease {
    return mapReleaseRowToCandidate(row.releaseItem, row.score);
}

function mapDomainReleaseToCandidate(release: ReleaseItem): CandidateRelease {
    const variants: CandidateVariant[] = release.variants
        .map((variant) => {
            const provider = normalizeProvider(variant.provider ?? variant.sourceProvider);
            const providerId = variant.providerId ?? variant.sourceId;
            if (!provider || !providerId) return null;

            return {
                provider,
                providerId,
                isPlayable: Boolean(variant.isPlayable || variant.previewUrl || variant.streamUrl),
            };
        })
        .filter((variant): variant is CandidateVariant => Boolean(variant));

    return {
        id: release.id,
        title: release.canonicalTitle,
        artist: release.canonicalArtist,
        coverUrl: release.coverUrl ?? null,
        releaseDate: null,
        createdAt: new Date(),
        missingSignal: 0.6,
        variants,
        isTopSignal: false,
        isNewSignal: false,
    };
}

async function loadLiveArtistCandidates(
    query: MissingRuQuery,
    requestId?: string,
    limit: number = LIVE_ARTIST_SEARCH_LIMIT
): Promise<CandidateRelease[]> {
    if (!query.artist || !ENABLE_LIVE_ARTIST_SEARCH) return [];

    try {
        const response = await performSearch({
            requestId: requestId ?? `missing-live-${crypto.randomUUID()}`,
            q: query.artist,
            entityType: "track",
            types: "track",
            sources: getEnabledCatalogSourcesQueryValue(),
            homeMarket: query.homeMarket,
            compareMarkets: query.compareMarkets,
            missingOnly: false,
            limit,
            offset: 0,
            maxPerSource: limit,
        });

        return response.results.map(mapDomainReleaseToCandidate);
    } catch (error) {
        logger.warn("Live artist search fallback failed for missing RU", {
            requestId,
            artist: query.artist,
            error: error instanceof Error ? error.message : String(error),
        });
        return [];
    }
}

function buildReleaseItemWhere(query: MissingRuQuery): Prisma.ReleaseItemWhereInput {
    const where: Prisma.ReleaseItemWhereInput = {};

    if (query.artist) {
        const artistTerms = expandArtistSearchTerms(query.artist);
        const dbArtistTerms = Array.from(
            new Set(artistTerms.flatMap((term) => expandCyrillicYoVariants(term)))
        );

        if (dbArtistTerms.length > 0) {
            where.OR = dbArtistTerms.flatMap((term) => ([
                {
                    artist: {
                        contains: term,
                        mode: "insensitive",
                    },
                },
                {
                    canonicalArtist: {
                        contains: term,
                        mode: "insensitive",
                    },
                },
            ]));
        }
    }

    if (query.dateFrom || query.dateTo) {
        const releaseWhere: Prisma.DateTimeNullableFilter = {};

        if (query.dateFrom) {
            releaseWhere.gte = query.dateFrom;
        }

        if (query.dateTo) {
            releaseWhere.lte = endOfDay(query.dateTo);
        }

        where.release = releaseWhere;
    }

    if (query.platform) {
        const provider = PLATFORM_TO_PROVIDER[query.platform];
        where.variants = {
            some: {
                OR: [
                    { provider },
                    { sourceProvider: provider },
                ],
            },
        };
    }

    return where;
}

async function loadMissingCandidatesBatch(input: {
    homeMarket: string;
    evidenceMode: MissingRuEvidenceFilter;
    policyConfidence: MissingRuPolicyConfidenceFilter;
    skip: number;
    take: number;
    releaseWhere: Prisma.ReleaseItemWhereInput;
}): Promise<CandidateRelease[]> {
    try {
        const where: Prisma.MissingInMarketWhereInput = {
            homeMarket: input.homeMarket.toUpperCase(),
        };
        applyMissingEvidenceWhere({
            where,
            evidenceMode: input.evidenceMode,
            policyConfidence: input.policyConfidence,
        });

        if (Object.keys(input.releaseWhere).length > 0) {
            where.releaseItem = { is: input.releaseWhere };
        }

        const rows = await prisma.missingInMarket.findMany({
            where,
            orderBy: [{ score: "desc" }, { lastSeenAt: "desc" }],
            skip: input.skip,
            take: input.take,
            select: {
                score: true,
                releaseItem: {
                    select: {
                        id: true,
                        title: true,
                        artist: true,
                        coverUrl: true,
                        release: true,
                        createdAt: true,
                        variants: {
                            select: {
                                sourceProvider: true,
                                sourceId: true,
                                provider: true,
                                providerId: true,
                                isPlayable: true,
                            },
                        },
                    },
                },
            },
        });

        return rows.map(mapMissingRowToCandidate);
    } catch (error) {
        logger.error("Failed to load missing candidates batch", error, {
            homeMarket: input.homeMarket,
            skip: input.skip,
            take: input.take,
        });

        return [];
    }
}

async function loadFallbackCandidatesBatch(input: {
    skip: number;
    take: number;
    releaseWhere: Prisma.ReleaseItemWhereInput;
    excludeIds: string[];
}): Promise<CandidateRelease[]> {
    try {
        const where: Prisma.ReleaseItemWhereInput = {
            ...input.releaseWhere,
        };

        if (input.excludeIds.length > 0) {
            where.id = { notIn: input.excludeIds };
        }

        const rows = await prisma.releaseItem.findMany({
            where,
            orderBy: [{ updatedAt: "desc" }],
            skip: input.skip,
            take: input.take,
            select: {
                id: true,
                title: true,
                artist: true,
                coverUrl: true,
                release: true,
                createdAt: true,
                variants: {
                    select: {
                        sourceProvider: true,
                        sourceId: true,
                        provider: true,
                        providerId: true,
                        isPlayable: true,
                    },
                },
            },
        });

        return rows.map((row) => mapReleaseRowToCandidate(row, 0.5));
    } catch (error) {
        logger.error("Failed to load fallback candidates batch", error, {
            skip: input.skip,
            take: input.take,
        });

        return [];
    }
}

async function loadSearchCandidates(
    query: MissingRuQuery,
    targetCount: number,
    requestId?: string
): Promise<CandidateRelease[]> {
    const releaseWhere = buildReleaseItemWhere(query);
    const hasArtistSearch = Boolean(query.artist);
    const desiredCandidates = hasArtistSearch
        ? MAX_SEARCH_SCAN_ROWS
        : Math.max(targetCount * 2, query.limit * 4);

    const candidates: CandidateRelease[] = [];
    const seenIds = new Set<string>();

    if (hasArtistSearch && ENABLE_STRICT_ARTIST_SOURCE_MODE && ENABLE_LIVE_ARTIST_SEARCH) {
        const liveLimit = clamp(
            Math.max(targetCount * 3, LIVE_ARTIST_SEARCH_LIMIT),
            LIVE_ARTIST_SEARCH_LIMIT,
            LIVE_ARTIST_SEARCH_MAX_LIMIT
        );
        const liveCandidates = await loadLiveArtistCandidates(query, requestId, liveLimit);
        for (const candidate of liveCandidates) {
            if (seenIds.has(candidate.id)) continue;
            seenIds.add(candidate.id);
            candidates.push(candidate);
            if (candidates.length >= desiredCandidates) break;
        }

        return candidates;
    }

    let missingSkip = 0;
    let missingScanned = 0;

    while (missingScanned < MAX_SEARCH_SCAN_ROWS && candidates.length < desiredCandidates) {
        const batch = await loadMissingCandidatesBatch({
            homeMarket: query.homeMarket,
            evidenceMode: query.evidenceMode,
            policyConfidence: query.policyConfidence,
            skip: missingSkip,
            take: SEARCH_BATCH_SIZE,
            releaseWhere,
        });

        if (batch.length === 0) break;

        missingSkip += batch.length;
        missingScanned += batch.length;

        for (const candidate of batch) {
            if (seenIds.has(candidate.id)) continue;
            seenIds.add(candidate.id);
            candidates.push(candidate);
        }
    }

    if (candidates.length >= desiredCandidates) {
        return candidates;
    }

    let fallbackSkip = 0;
    let fallbackScanned = 0;

    while (fallbackScanned < MAX_SEARCH_SCAN_ROWS && candidates.length < desiredCandidates) {
        const batch = await loadFallbackCandidatesBatch({
            skip: fallbackSkip,
            take: SEARCH_BATCH_SIZE,
            releaseWhere,
            excludeIds: Array.from(seenIds),
        });

        if (batch.length === 0) break;

        fallbackSkip += batch.length;
        fallbackScanned += batch.length;

        for (const candidate of batch) {
            if (seenIds.has(candidate.id)) continue;
            seenIds.add(candidate.id);
            candidates.push(candidate);
        }
    }

    if (candidates.length === 0 && query.artist) {
        const liveLimit = clamp(
            Math.max(targetCount * 2, LIVE_ARTIST_SEARCH_LIMIT),
            LIVE_ARTIST_SEARCH_LIMIT,
            LIVE_ARTIST_SEARCH_MAX_LIMIT
        );
        const liveCandidates = await loadLiveArtistCandidates(query, requestId, liveLimit);
        for (const candidate of liveCandidates) {
            if (seenIds.has(candidate.id)) continue;
            seenIds.add(candidate.id);
            candidates.push(candidate);
        }
    }

    return candidates;
}

async function loadDefaultCandidates(query: MissingRuQuery, targetCount: number, requestId?: string): Promise<CandidateRelease[]> {
    const seedLimit = clamp(Math.max(targetCount * 4, DEFAULT_SEED_MIN), DEFAULT_SEED_MIN, DEFAULT_SEED_MAX);
    const discoveryLimit = clamp(Math.max(targetCount * 2, DEFAULT_LIMIT), DEFAULT_LIMIT, DEFAULT_DISCOVERY_LIMIT);

    const candidatesById = new Map<string, CandidateRelease>();
    const missingSignalById = new Map<string, number>();
    const topSignalIds = new Set<string>();
    const newSignalIds = new Set<string>();

    try {
        const missingRows = await prisma.missingInMarket.findMany({
            where: (() => {
                const where: Prisma.MissingInMarketWhereInput = {
                    homeMarket: query.homeMarket.toUpperCase(),
                };
                applyMissingEvidenceWhere({
                    where,
                    evidenceMode: query.evidenceMode,
                    policyConfidence: query.policyConfidence,
                });
                return where;
            })(),
            orderBy: [{ score: "desc" }, { lastSeenAt: "desc" }],
            take: seedLimit,
            select: {
                score: true,
                releaseItem: {
                    select: {
                        id: true,
                        title: true,
                        artist: true,
                        coverUrl: true,
                        release: true,
                        createdAt: true,
                        variants: {
                            select: {
                                sourceProvider: true,
                                sourceId: true,
                                provider: true,
                                providerId: true,
                                isPlayable: true,
                            },
                        },
                    },
                },
            },
        });

        for (const row of missingRows) {
            const candidate = mapMissingRowToCandidate(row);
            candidatesById.set(candidate.id, candidate);
            missingSignalById.set(candidate.id, candidate.missingSignal);
        }
    } catch (error) {
        logger.error("Failed to load MissingInMarket default candidates", error, {
            requestId,
            homeMarket: query.homeMarket,
            seedLimit,
        });
    }

    const [chartsIds, outsideHomeNewIds] = await Promise.all([
        (async () => {
            try {
                const releases = await getChartsReleases(discoveryLimit);
                return releases.map((release) => release.id);
            } catch (error) {
                logger.error("Failed to load charts for default missing feed", error, {
                    requestId,
                    discoveryLimit,
                });

                return [] as string[];
            }
        })(),
        (async () => {
            try {
                const feed = await getOutsideHomeNewFeed({
                    homeMarket: query.homeMarket,
                    limit: discoveryLimit,
                });

                return feed.results.map((release) => release.id);
            } catch (error) {
                logger.error("Failed to load outside-home-new feed for missing page", error, {
                    requestId,
                    homeMarket: query.homeMarket,
                    discoveryLimit,
                });

                return [] as string[];
            }
        })(),
    ]);

    for (const id of chartsIds) {
        topSignalIds.add(id);
    }

    for (const id of outsideHomeNewIds) {
        newSignalIds.add(id);
    }

    const idsToHydrate = Array.from(new Set([...chartsIds, ...outsideHomeNewIds]))
        .filter((id) => !candidatesById.has(id));

    if (idsToHydrate.length > 0) {
        try {
            const hydratedRows = await prisma.releaseItem.findMany({
                where: { id: { in: idsToHydrate } },
                select: {
                    id: true,
                    title: true,
                    artist: true,
                    coverUrl: true,
                    release: true,
                    createdAt: true,
                    variants: {
                        select: {
                            sourceProvider: true,
                            sourceId: true,
                            provider: true,
                            providerId: true,
                            isPlayable: true,
                        },
                    },
                },
            });

            for (const row of hydratedRows) {
                const signal = missingSignalById.get(row.id) ?? 0.5;
                candidatesById.set(row.id, mapReleaseRowToCandidate(row, signal));
            }
        } catch (error) {
            logger.error("Failed to hydrate default feed release rows", error, {
                requestId,
                idsToHydrate: idsToHydrate.length,
            });
        }
    }

    const fallbackTarget = Math.min(
        MAX_SEARCH_SCAN_ROWS,
        Math.max(seedLimit, targetCount * 10, DEFAULT_SEED_MAX)
    );
    if (candidatesById.size < fallbackTarget) {
        try {
            const excludedIds = Array.from(candidatesById.keys());
            let fallbackSkip = 0;
            let fallbackScanned = 0;

            while (fallbackScanned < MAX_SEARCH_SCAN_ROWS && candidatesById.size < fallbackTarget) {
                const fallbackRows = await prisma.releaseItem.findMany({
                    where: excludedIds.length > 0
                        ? {
                            id: { notIn: excludedIds },
                        }
                        : undefined,
                    orderBy: [{ updatedAt: "desc" }],
                    skip: fallbackSkip,
                    take: SEARCH_BATCH_SIZE,
                    select: {
                        id: true,
                        title: true,
                        artist: true,
                        coverUrl: true,
                        release: true,
                        createdAt: true,
                        variants: {
                            select: {
                                sourceProvider: true,
                                sourceId: true,
                                provider: true,
                                providerId: true,
                                isPlayable: true,
                            },
                        },
                    },
                });

                if (fallbackRows.length === 0) break;

                fallbackSkip += fallbackRows.length;
                fallbackScanned += fallbackRows.length;

                for (const row of fallbackRows) {
                    if (candidatesById.has(row.id)) continue;
                    const signal = missingSignalById.get(row.id) ?? 0.5;
                    candidatesById.set(row.id, mapReleaseRowToCandidate(row, signal));
                }
            }
        } catch (error) {
            logger.error("Failed to load default fallback release rows", error, {
                requestId,
                fallbackTarget,
                existingCandidates: candidatesById.size,
            });
        }
    }

    for (const candidate of candidatesById.values()) {
        candidate.isTopSignal = topSignalIds.has(candidate.id);
        candidate.isNewSignal = newSignalIds.has(candidate.id);
    }

    return Array.from(candidatesById.values());
}

async function loadAvailabilityCache(
    variants: CandidateVariant[],
    markets: string[]
): Promise<Map<string, CachedAvailabilityEntry>> {
    const uniqueVariants = Array.from(
        new Map(
            variants.map((variant) => [
                `${variant.provider}:${variant.providerId}`,
                variant,
            ])
        ).values()
    );

    if (uniqueVariants.length === 0) return new Map();

    try {
        const rows = await prisma.availabilityCache.findMany({
            where: {
                market: { in: markets.map((market) => market.toUpperCase()) },
                OR: uniqueVariants.map((variant) => ({
                    provider: variant.provider,
                    providerId: variant.providerId,
                })),
            },
            select: {
                provider: true,
                providerId: true,
                market: true,
                status: true,
                source: true,
                reason: true,
            },
        });

        const map = new Map<string, CachedAvailabilityEntry>();
        for (const row of rows) {
            const provider = normalizeProvider(row.provider);
            if (!provider) continue;
            const status = normalizeAvailabilityStatus(row.status);

            if (!isConfirmedReason(provider, row.reason)) continue;

            map.set(availabilityMapKey(provider, row.providerId, row.market), {
                status,
                reason: row.reason ?? null,
            });
        }

        return map;
    } catch (error) {
        logger.error("Failed to load availability cache for missing releases", error, {
            variants: uniqueVariants.length,
            markets: markets.join(","),
        });

        return new Map();
    }
}

function matchesGenreFilter(genres: string[], genreFilter: string | undefined): boolean {
    if (!genreFilter) return true;
    const normalized = genreFilter.toLowerCase().trim();
    if (!normalized) return true;
    return genres.some((genre) => genre.includes(normalized) || normalized.includes(genre));
}

function compareDefaultFeedPriority(left: MissingRuRelease, right: MissingRuRelease): number {
    if (left.is_top !== right.is_top) return left.is_top ? -1 : 1;
    if (left.is_new !== right.is_new) return left.is_new ? -1 : 1;

    const scoreDelta = right.total_score - left.total_score;
    if (scoreDelta !== 0) return scoreDelta;

    const evidenceDelta = summaryPriority(right.evidenceSummary) - summaryPriority(left.evidenceSummary);
    if (evidenceDelta !== 0) return evidenceDelta;

    const dateDelta = (Date.parse(right.release_date) || 0) - (Date.parse(left.release_date) || 0);
    if (dateDelta !== 0) return dateDelta;

    return left.id.localeCompare(right.id);
}

function normalizeIndexEvidenceMode(value: string): MissingRuEvidenceMode {
    if (value === "confirmed" || value === "policy" || value === "mixed") {
        return value;
    }

    return "confirmed";
}

function normalizeIndexMissingPlatforms(values: string[]): MissingPlatform[] {
    return values
        .map((value) => parsePlatform(value))
        .filter((value): value is MissingPlatform => Boolean(value));
}

function isIndexSortSupported(sortBy: MissingRuSortBy): boolean {
    return sortBy === "rating" || sortBy === "popularity" || sortBy === "release_date";
}

function canServeMissingQueryFromIndex(query: MissingRuQuery): boolean {
    if (!isIndexSortSupported(query.sortBy)) return false;
    if (query.genre) return false;
    return true;
}

function toIndexSortOrder(input: MissingRuQuery): Prisma.MissingInMarketOrderByWithRelationInput[] {
    const direction = input.sortOrder;

    if (input.sortBy === "release_date") {
        return [
            { releaseItem: { release: direction } },
            { score: "desc" },
            { computedAt: "desc" },
        ];
    }

    return [
        { score: direction },
        { computedAt: direction === "asc" ? "asc" : "desc" },
    ];
}

function buildIndexReleaseWhere(query: MissingRuQuery): Prisma.ReleaseItemWhereInput {
    const where: Prisma.ReleaseItemWhereInput = {};

    if (query.artist) {
        const artistTerms = expandArtistSearchTerms(query.artist);
        const dbArtistTerms = Array.from(
            new Set(artistTerms.flatMap((term) => expandCyrillicYoVariants(term)))
        );

        if (dbArtistTerms.length > 0) {
            where.OR = dbArtistTerms.flatMap((term) => ([
                {
                    artist: {
                        contains: term,
                        mode: "insensitive",
                    },
                },
                {
                    canonicalArtist: {
                        contains: term,
                        mode: "insensitive",
                    },
                },
            ]));
        }
    }

    if (query.dateFrom || query.dateTo) {
        const releaseWhere: Prisma.DateTimeNullableFilter = {};
        if (query.dateFrom) {
            releaseWhere.gte = query.dateFrom;
        }
        if (query.dateTo) {
            releaseWhere.lte = endOfDay(query.dateTo);
        }

        where.release = releaseWhere;
    }

    return where;
}

function buildMissingIndexWhere(query: MissingRuQuery): Prisma.MissingInMarketWhereInput {
    const compareMarketsKey = normalizeMarketSet(query.compareMarkets).join(",");
    const where: Prisma.MissingInMarketWhereInput = {
        homeMarket: query.homeMarket.toUpperCase(),
        compareMarketsKey,
        missingPlatforms: {
            isEmpty: false,
        },
    };
    applyMissingEvidenceWhere({
        where,
        evidenceMode: query.evidenceMode,
        policyConfidence: query.policyConfidence,
    });

    const releaseWhere = buildIndexReleaseWhere(query);
    if (Object.keys(releaseWhere).length > 0) {
        where.releaseItem = {
            is: releaseWhere,
        };
    }

    if (query.platform) {
        where.missingPlatforms = {
            has: query.platform,
        };
    }

    const scoreFilter: Prisma.FloatFilter = {};
    if (typeof query.popularityMin === "number") {
        scoreFilter.gte = clamp(query.popularityMin / 100, 0, 1);
    }

    if (typeof query.popularityMax === "number") {
        scoreFilter.lte = clamp(query.popularityMax / 100, 0, 1);
    }

    if (Object.keys(scoreFilter).length > 0) {
        where.score = scoreFilter;
    }

    return where;
}

function mapMissingIndexRowToRelease(input: {
    row: MissingIndexRow;
    query: MissingRuQuery;
}): MissingRuRelease | null {
    const enabledPlatforms = getEnabledMissingPlatforms();
    const enabledSet = new Set(enabledPlatforms);
    const missingPlatforms = normalizeIndexMissingPlatforms(input.row.missingPlatforms)
        .filter((platform) => enabledSet.has(platform));

    if (missingPlatforms.length === 0) return null;

    const releaseDate = input.row.releaseItem.release ?? input.row.releaseItem.createdAt;
    const ageDays = Math.max(0, (Date.now() - releaseDate.getTime()) / (1000 * 60 * 60 * 24));
    const isNew = ageDays <= DEFAULT_NEW_WINDOW_DAYS;
    const totalScore = roundScore(clamp(input.row.score, 0, 1) * 100);
    const evidenceSummary = normalizeIndexEvidenceMode(input.row.evidenceMode);
    const policyConfidence = evidenceSummary === "policy"
        ? (normalizePolicyConfidence(input.row.policyConfidence) ?? "HIGH")
        : null;
    const variantProviders = new Set<CatalogProvider>();

    for (const variant of input.row.releaseItem.variants) {
        const provider = normalizeProvider(variant.provider ?? variant.sourceProvider);
        if (provider) variantProviders.add(provider);
    }

    const platforms: MissingRuRelease["platforms"] = {
        spotify: { available: false, available_in_ru: false, available_in_compare: false, score: 0, isTop: false, isNew, evidence: "unknown", evidenceReason: null },
        youtube_music: { available: false, available_in_ru: false, available_in_compare: false, score: 0, isTop: false, isNew, evidence: "unknown", evidenceReason: null },
        apple_music: { available: false, available_in_ru: false, available_in_compare: false, score: 0, isTop: false, isNew, evidence: "unknown", evidenceReason: null },
        yandex_music: { available: false, available_in_ru: false, available_in_compare: false, score: 0, isTop: false, isNew, evidence: "unknown", evidenceReason: null },
    };

    for (const platform of ALL_MISSING_PLATFORMS) {
        const provider = PLATFORM_TO_PROVIDER[platform];
        const hasVariant = variantProviders.has(provider);
        const isMissing = missingPlatforms.includes(platform);
        const evidence: MissingRuPlatformEvidence = isMissing
            ? (evidenceSummary === "policy" ? "policy" : "confirmed")
            : "unknown";
        const score = isMissing
            ? totalScore
            : (hasVariant ? roundScore(totalScore * 0.6) : 0);

        platforms[platform] = {
            available: hasVariant || isMissing,
            available_in_ru: hasVariant && !isMissing,
            available_in_compare: hasVariant || isMissing,
            score,
            isTop: false,
            isNew,
            evidence,
            evidenceReason: isMissing ? input.row.evidenceReason : null,
        };
    }

    const platformRows = enabledPlatforms.map((platform) => platforms[platform]);
    const platformsCount = platformRows.filter((row) => row.available).length;
    const compareAvailabilityRatio = platformsCount > 0
        ? platformRows.filter((row) => row.available && row.available_in_compare).length / platformsCount
        : 0;
    const genres = inferGenres(input.row.releaseItem.title, input.row.releaseItem.artist);

    return {
        id: input.row.releaseItem.id,
        artist: input.row.releaseItem.artist,
        title: input.row.releaseItem.title,
        release_date: releaseDate.toISOString().slice(0, 10),
        cover: input.row.releaseItem.coverUrl,
        genres,
        platforms,
        missing_platforms: missingPlatforms,
        total_score: totalScore,
        is_top: false,
        is_new: isNew,
        evidenceSummary,
        policyConfidence,
        explain: {
            totalScore,
            scoreByPlatform: {
                spotify: platforms.spotify.score,
                youtube_music: platforms.youtube_music.score,
                apple_music: platforms.apple_music.score,
                yandex_music: platforms.yandex_music.score,
            },
            features: {
                freshness: roundFeature(clamp(1 - (ageDays / 90), 0, 1)),
                platformsCount,
                missingPlatformsCount: missingPlatforms.length,
                compareAvailabilityRatio: roundFeature(compareAvailabilityRatio),
                missingSignal: roundFeature(clamp(input.row.score, 0, 1)),
                trendScore: roundFeature(isNew ? 0.7 : 0.2),
            },
            weightBreakdown: {
                spotify: roundFeature(TOTAL_SCORE_WEIGHTS.spotify),
                youtube: roundFeature(TOTAL_SCORE_WEIGHTS.youtube),
                apple: roundFeature(TOTAL_SCORE_WEIGHTS.apple),
                yandex: roundFeature(TOTAL_SCORE_WEIGHTS.yandex),
            },
        },
    };
}

async function loadMissingRuFromIndex(
    query: MissingRuQuery,
    options: { requestId?: string; includeDebug?: boolean } = {}
): Promise<MissingRuResponse | null> {
    if (!canServeMissingQueryFromIndex(query)) {
        return null;
    }

    const whereAll = buildMissingIndexWhere({ ...query, evidenceMode: "all", policyConfidence: "all" });
    const whereConfirmed = buildMissingIndexWhere({ ...query, evidenceMode: "confirmed" });
    const wherePolicy = buildMissingIndexWhere({ ...query, evidenceMode: "policy", policyConfidence: "all" });
    const wherePolicyHigh = buildMissingIndexWhere({ ...query, evidenceMode: "policy", policyConfidence: "high" });
    const wherePolicyMedium = buildMissingIndexWhere({ ...query, evidenceMode: "policy", policyConfidence: "medium" });
    const where = buildMissingIndexWhere(query);

    const [totalAll, totalConfirmed, totalPolicy, totalPolicyHigh, totalPolicyMedium, total] = await Promise.all([
        prisma.missingInMarket.count({ where: whereAll }).catch((error) => {
            logger.error("Missing RU index all-count failed", error, {
                requestId: options.requestId,
                homeMarket: query.homeMarket,
            });
            return 0;
        }),
        prisma.missingInMarket.count({ where: whereConfirmed }).catch((error) => {
            logger.error("Missing RU index confirmed-count failed", error, {
                requestId: options.requestId,
                homeMarket: query.homeMarket,
            });
            return 0;
        }),
        prisma.missingInMarket.count({ where: wherePolicy }).catch((error) => {
            logger.error("Missing RU index policy-count failed", error, {
                requestId: options.requestId,
                homeMarket: query.homeMarket,
            });
            return 0;
        }),
        prisma.missingInMarket.count({ where: wherePolicyHigh }).catch((error) => {
            logger.error("Missing RU index policy-high-count failed", error, {
                requestId: options.requestId,
                homeMarket: query.homeMarket,
            });
            return 0;
        }),
        prisma.missingInMarket.count({ where: wherePolicyMedium }).catch((error) => {
            logger.error("Missing RU index policy-medium-count failed", error, {
                requestId: options.requestId,
                homeMarket: query.homeMarket,
            });
            return 0;
        }),
        prisma.missingInMarket.count({ where }).catch((error) => {
            logger.error("Missing RU index count failed", error, {
                requestId: options.requestId,
                homeMarket: query.homeMarket,
            });
            return 0;
        }),
    ]);

    if (totalAll === 0) {
        return null;
    }

    if (total === 0) {
        return {
            mode: detectMissingRuMode(query),
            evidenceMode: "mixed",
            source: "index",
            items: [],
            meta: {
                total,
                offset: query.offset,
                limit: query.limit,
                totalConfirmed,
                totalPolicy,
                totalAll,
                policyConfidenceBreakdown: {
                    HIGH: totalPolicyHigh,
                    MEDIUM: totalPolicyMedium,
                },
            },
            releases: [],
            total,
            limit: query.limit,
            offset: query.offset,
            has_more: false,
            debug: options.includeDebug
                ? {
                    mode: detectMissingRuMode(query),
                    candidates_loaded: total,
                    candidate_variants: 0,
                    stage_with_variants: total,
                    stage_missing_in_ru: total,
                    stage_platform_filter: total,
                    stage_popularity_filter: total,
                    stage_date_filter: total,
                    stage_artist_filter: total,
                    stage_genre_filter: total,
                    stage_final: 0,
                    total_after_filters: total,
                    returned: 0,
                    offset: query.offset,
                    limit: query.limit,
                }
                : undefined,
        };
    }

    const rows = await prisma.missingInMarket.findMany({
        where,
        orderBy: toIndexSortOrder(query),
        skip: query.offset,
        take: query.limit,
        select: {
            score: true,
            evidenceMode: true,
            evidenceReason: true,
            policyConfidence: true,
            missingPlatforms: true,
            releaseItem: {
                select: {
                    id: true,
                    title: true,
                    artist: true,
                    coverUrl: true,
                    release: true,
                    createdAt: true,
                    variants: {
                        select: {
                            sourceProvider: true,
                            sourceId: true,
                            provider: true,
                            providerId: true,
                            isPlayable: true,
                        },
                    },
                },
            },
        },
    }).catch((error) => {
        logger.error("Missing RU index fetch failed", error, {
            requestId: options.requestId,
            homeMarket: query.homeMarket,
        });
        return [] as MissingIndexRow[];
    });

    const mapped = rows
        .map((row) => mapMissingIndexRowToRelease({ row, query }))
        .filter((row): row is MissingRuRelease => Boolean(row));
    const evidenceMode = deriveEvidenceMode(mapped);
    const hasMore = query.offset + query.limit < total;

    const debugStats: MissingRuDebugInfo = {
        mode: detectMissingRuMode(query),
        candidates_loaded: total,
        candidate_variants: 0,
        stage_with_variants: total,
        stage_missing_in_ru: total,
        stage_platform_filter: total,
        stage_popularity_filter: total,
        stage_date_filter: total,
        stage_artist_filter: total,
        stage_genre_filter: total,
        stage_final: total,
        total_after_filters: total,
        returned: mapped.length,
        offset: query.offset,
        limit: query.limit,
    };

    logger.info("Missing RU index response ready", {
        requestId: options.requestId,
        source: "index",
        total,
        returned: mapped.length,
        offset: query.offset,
        limit: query.limit,
    });

    return {
        mode: detectMissingRuMode(query),
        evidenceMode,
        source: "index",
        items: mapped,
        meta: {
            total,
            offset: query.offset,
            limit: query.limit,
            totalConfirmed,
            totalPolicy,
            totalAll,
            policyConfidenceBreakdown: {
                HIGH: totalPolicyHigh,
                MEDIUM: totalPolicyMedium,
            },
        },
        releases: mapped,
        total,
        limit: query.limit,
        offset: query.offset,
        has_more: hasMore,
        debug: options.includeDebug ? debugStats : undefined,
    };
}

export async function getMissingRuReleases(
    query: MissingRuQuery,
    options: {
        requestId?: string;
        includeDebug?: boolean;
        preferIndex?: boolean;
        liveSearchEnabled?: boolean;
    } = {}
): Promise<MissingRuResponse> {
    const normalizedQuery = normalizeQueryToEnabledSources(query);
    const preferIndex = options.preferIndex ?? isMissingIndexPrimaryEnabled();
    const forceLive = options.liveSearchEnabled ?? isMissingLivePipelineEnabled();

    if (preferIndex && !forceLive) {
        const indexed = await loadMissingRuFromIndex(normalizedQuery, options);
        if (indexed) {
            return indexed;
        }
    }

    const mode = detectMissingRuMode(normalizedQuery);
    const requestId = options.requestId;
    const targetCount = normalizedQuery.offset + normalizedQuery.limit;
    const enabledPlatforms = getEnabledMissingPlatforms();
    const enabledPlatformSet = new Set(enabledPlatforms);

    logger.info("Missing RU query received", {
        requestId,
        mode,
        normalizedQuery: toMissingRuQueryParams(normalizedQuery),
    });

    const markets = [normalizedQuery.homeMarket, ...normalizedQuery.compareMarkets].map((market) => market.toUpperCase());

    const candidates = mode === "default"
        ? await loadDefaultCandidates(normalizedQuery, targetCount, requestId)
        : await loadSearchCandidates(normalizedQuery, targetCount, requestId);

    const candidateVariants = candidates.flatMap((candidate) => candidate.variants);
    const availabilityCache = await loadAvailabilityCache(candidateVariants, markets);

    const stats = {
        mode,
        candidates_loaded: candidates.length,
        candidate_variants: candidateVariants.length,
        stage_with_variants: 0,
        stage_missing_in_ru: 0,
        stage_platform_filter: 0,
        stage_popularity_filter: 0,
        stage_date_filter: 0,
        stage_artist_filter: 0,
        stage_genre_filter: 0,
        stage_final: 0,
    };
    const artistTerms = normalizedQuery.artist
        ? expandArtistSearchTerms(normalizedQuery.artist, {
            includeAliases: !ENABLE_STRICT_ARTIST_SOURCE_MODE,
        })
        : [];

    const now = Date.now();
    const filtered: MissingRuRelease[] = [];

    for (const candidate of candidates) {
        if (candidate.variants.length === 0) continue;
        stats.stage_with_variants++;

        const byPlatform: Record<MissingPlatform, CandidateVariant[]> = {
            spotify: [],
            youtube_music: [],
            apple_music: [],
            yandex_music: [],
        };

        for (const variant of candidate.variants) {
            const platform = PROVIDER_TO_PLATFORM[variant.provider];
            byPlatform[platform].push(variant);
        }

        const enabledVariantCount = enabledPlatforms.reduce(
            (count, platform) => count + byPlatform[platform].length,
            0
        );
        if (enabledVariantCount === 0) continue;

        const releaseDate = candidate.releaseDate ?? candidate.createdAt;
        const ageDays = Math.max(0, (now - releaseDate.getTime()) / (1000 * 60 * 60 * 24));
        const freshness = clamp(1 - (ageDays / 90), 0, 1);
        const trendScore = clamp(
            (candidate.isTopSignal ? 0.6 : 0)
            + ((candidate.isNewSignal || ageDays <= DEFAULT_NEW_WINDOW_DAYS) ? 0.4 : 0),
            0,
            1
        );

        const platformSnapshots: MissingRuRelease["platforms"] = {
            spotify: { available: false, available_in_ru: false, available_in_compare: false, score: 0, isTop: false, isNew: false, evidence: "unknown", evidenceReason: null },
            youtube_music: { available: false, available_in_ru: false, available_in_compare: false, score: 0, isTop: false, isNew: false, evidence: "unknown", evidenceReason: null },
            apple_music: { available: false, available_in_ru: false, available_in_compare: false, score: 0, isTop: false, isNew: false, evidence: "unknown", evidenceReason: null },
            yandex_music: { available: false, available_in_ru: false, available_in_compare: false, score: 0, isTop: false, isNew: false, evidence: "unknown", evidenceReason: null },
        };

        const missingPlatforms: MissingPlatform[] = [];

        for (const platform of enabledPlatforms) {
            const platformVariants = byPlatform[platform];
            if (platformVariants.length === 0) continue;

            const representative = platformVariants[0];
            const signals: AvailabilityEvidenceEntry[] = markets.map((market) => {
                const evidence = resolveAvailabilityEvidence({
                    provider: representative.provider,
                    providerId: representative.providerId,
                    market,
                    availabilityCache,
                });

                return {
                    ...evidence,
                    status: normalizeAvailabilityForMissingRu(representative.provider, market, evidence.status),
                };
            });
            const statuses = signals.map((signal) => signal.status);

            const ruStatus = statuses[0];
            const compareStatuses = statuses.slice(1);
            const availableInCompare = compareStatuses.some((status) => status === "AVAILABLE");
            const compareRatio = compareStatuses.length > 0
                ? compareStatuses.filter((status) => status === "AVAILABLE").length / compareStatuses.length
                : 0;
            const missingInRu = ruStatus === "UNAVAILABLE" && availableInCompare;
            const score = computePlatformScore({
                platform,
                variantCount: platformVariants.length,
                isPlayable: platformVariants.some((variant) => variant.isPlayable),
                freshness,
                availabilityRatio: compareRatio,
                missingInRu,
                missingSignal: candidate.missingSignal,
            });
            const platformEvidence = pickPlatformEvidence(signals);
            const platformEvidenceReason = pickEvidenceReason(signals, platformEvidence);

            platformSnapshots[platform] = {
                available: true,
                available_in_ru: ruStatus === "AVAILABLE",
                available_in_compare: availableInCompare,
                score,
                isTop: candidate.isTopSignal,
                isNew: candidate.isNewSignal || ageDays <= DEFAULT_NEW_WINDOW_DAYS,
                evidence: platformEvidence,
                evidenceReason: platformEvidenceReason,
            };

            if (missingInRu) {
                missingPlatforms.push(platform);
            }
        }

        // RU home-market fallback for YouTube/Yandex-only catalogs:
        // if release exists on YouTube for compare markets but has no Yandex variant at all,
        // treat it as missing in RU home catalog.
        if (
            ENABLE_YANDEX_HOME_GAP_FALLBACK
            && enabledPlatformSet.has("youtube_music")
            && enabledPlatformSet.has("yandex_music")
            && normalizedQuery.homeMarket.toUpperCase() === "RU"
            && byPlatform.youtube_music.length > 0
            && byPlatform.yandex_music.length === 0
            && platformSnapshots.youtube_music.available_in_compare
            && !missingPlatforms.includes("yandex_music")
        ) {
            const fallbackScore = computePlatformScore({
                platform: "yandex_music",
                variantCount: 0,
                isPlayable: false,
                freshness,
                availabilityRatio: platformSnapshots.youtube_music.available_in_compare ? 1 : 0,
                missingInRu: true,
                missingSignal: candidate.missingSignal,
            });

            platformSnapshots.yandex_music = {
                available: false,
                available_in_ru: false,
                available_in_compare: platformSnapshots.youtube_music.available_in_compare,
                score: fallbackScore,
                isTop: candidate.isTopSignal,
                isNew: candidate.isNewSignal || ageDays <= DEFAULT_NEW_WINDOW_DAYS,
                evidence: "policy",
                evidenceReason: "YANDEX_VARIANT_NOT_FOUND_IN_HOME_CATALOG",
            };
            missingPlatforms.push("yandex_music");
        }

        if (missingPlatforms.length === 0) continue;
        if (missingPlatforms.length > 0) {
            stats.stage_missing_in_ru++;
        }

        if (normalizedQuery.platform && !missingPlatforms.includes(normalizedQuery.platform)) continue;
        stats.stage_platform_filter++;

        const totalScore = normalizeTotalScore({
            spotify: platformSnapshots.spotify.score,
            youtube: platformSnapshots.youtube_music.score,
            apple: platformSnapshots.apple_music.score,
            yandex: platformSnapshots.yandex_music.score,
        });
        const platformRows = enabledPlatforms.map((platform) => platformSnapshots[platform]);
        const platformsCount = platformRows.filter((row) => row.available).length;
        const compareAvailabilityRatio = platformsCount > 0
            ? platformRows.filter((row) => row.available && row.available_in_compare).length / platformsCount
            : 0;

        if (typeof normalizedQuery.popularityMin === "number" && totalScore < normalizedQuery.popularityMin) continue;
        if (typeof normalizedQuery.popularityMax === "number" && totalScore > normalizedQuery.popularityMax) continue;
        stats.stage_popularity_filter++;

        if (normalizedQuery.dateFrom && releaseDate.getTime() < normalizedQuery.dateFrom.getTime()) continue;
        if (normalizedQuery.dateTo && releaseDate.getTime() > endOfDay(normalizedQuery.dateTo).getTime()) continue;
        stats.stage_date_filter++;

        if (artistTerms.length > 0) {
            const artistMatches = ENABLE_STRICT_ARTIST_SOURCE_MODE
                ? matchesArtistFilterStrict(candidate.artist, artistTerms)
                : matchesArtistFilter(candidate.artist, artistTerms);
            if (!artistMatches) continue;
        }
        stats.stage_artist_filter++;

        const genres = inferGenres(candidate.title, candidate.artist);
        if (!matchesGenreFilter(genres, normalizedQuery.genre)) continue;
        stats.stage_genre_filter++;
        const evidenceSummary = summarizeEvidence(missingPlatforms.map((platform) => platformSnapshots[platform].evidence));
        const policyConfidence = evidenceSummary === "policy" ? "HIGH" : null;

        filtered.push({
            id: candidate.id,
            artist: candidate.artist,
            title: candidate.title,
            release_date: releaseDate.toISOString().slice(0, 10),
            cover: candidate.coverUrl,
            genres,
            platforms: platformSnapshots,
            missing_platforms: missingPlatforms,
            total_score: totalScore,
            is_top: candidate.isTopSignal,
            is_new: candidate.isNewSignal || ageDays <= DEFAULT_NEW_WINDOW_DAYS,
            evidenceSummary,
            policyConfidence,
            explain: {
                totalScore,
                scoreByPlatform: {
                    spotify: platformSnapshots.spotify.score,
                    youtube_music: platformSnapshots.youtube_music.score,
                    apple_music: platformSnapshots.apple_music.score,
                    yandex_music: platformSnapshots.yandex_music.score,
                },
                features: {
                    freshness: roundFeature(freshness),
                    platformsCount,
                    missingPlatformsCount: missingPlatforms.length,
                    compareAvailabilityRatio: roundFeature(compareAvailabilityRatio),
                    missingSignal: roundFeature(candidate.missingSignal),
                    trendScore: roundFeature(trendScore),
                },
                weightBreakdown: {
                    spotify: roundFeature(TOTAL_SCORE_WEIGHTS.spotify),
                    youtube: roundFeature(TOTAL_SCORE_WEIGHTS.youtube),
                    apple: roundFeature(TOTAL_SCORE_WEIGHTS.apple),
                    yandex: roundFeature(TOTAL_SCORE_WEIGHTS.yandex),
                },
            },
        });
    }

    const evidenceTotals = countEvidenceTotals(filtered);
    const evidenceFiltered = filterItemsByEvidenceMode(
        filtered,
        normalizedQuery.evidenceMode,
        normalizedQuery.policyConfidence
    );

    stats.stage_final = evidenceFiltered.length;

    if (mode === "default") {
        evidenceFiltered.sort(compareDefaultFeedPriority);
    } else {
        evidenceFiltered.sort((left, right) => {
            const leftValue = scoreSortValue(left, normalizedQuery.sortBy);
            const rightValue = scoreSortValue(right, normalizedQuery.sortBy);
            const delta = leftValue - rightValue;
            return normalizedQuery.sortOrder === "asc" ? delta : -delta;
        });
    }

    const total = evidenceFiltered.length;
    const items = evidenceFiltered.slice(normalizedQuery.offset, normalizedQuery.offset + normalizedQuery.limit);
    const hasMore = normalizedQuery.offset + normalizedQuery.limit < total;
    const evidenceMode = deriveEvidenceMode(evidenceFiltered);
    const debugStats: MissingRuDebugInfo = {
        ...stats,
        total_after_filters: total,
        returned: items.length,
        offset: normalizedQuery.offset,
        limit: normalizedQuery.limit,
    };

    logger.info("Missing RU pipeline stats", {
        requestId,
        ...debugStats,
    });

    return {
        mode,
        evidenceMode,
        source: "live",
        items,
        meta: {
            total,
            offset: normalizedQuery.offset,
            limit: normalizedQuery.limit,
            totalConfirmed: evidenceTotals.totalConfirmed,
            totalPolicy: evidenceTotals.totalPolicy,
            totalAll: evidenceTotals.totalAll,
            policyConfidenceBreakdown: evidenceTotals.policyConfidenceBreakdown,
        },
        releases: items,
        total,
        limit: normalizedQuery.limit,
        offset: normalizedQuery.offset,
        has_more: hasMore,
        debug: options.includeDebug ? debugStats : undefined,
    };
}
