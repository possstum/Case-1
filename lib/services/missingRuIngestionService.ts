import { getCatalogAdapter } from "@/lib/adapters/catalog";
import { Prisma } from "@prisma/client";
import { AvailabilityStatus } from "@/lib/contracts/domain";
import { logger } from "@/lib/observability/logger";
import { deduplicateVariants, UnifiedReleaseItem } from "@/lib/pipeline/dedupe";
import { prisma } from "@/lib/prisma";
import { upsertReleaseItem } from "@/lib/releaseStore";
import { fuzzyScore, normalizeText } from "@/lib/search/text";
import { NormalizedReleaseVariant } from "@/types/integration";

const SUPPORTED_PROVIDERS = ["youtube", "yandex"] as const;
type IngestProvider = (typeof SUPPORTED_PROVIDERS)[number];

type MissingPlatform = "youtube_music" | "yandex_music";
type SeedScope = "PROD" | "TEST_ONLY";
type PolicyConfidence = "HIGH" | "MEDIUM";
type PolicyCompareCapability = "SEARCH_WITH_AVAILABILITY_FALLBACK" | "NOT_SUPPORTED";

const SEED_SOURCES = ["db_recent", "discovery_feed", "youtube_seed", "yandex_seed"] as const;
export type SeedSource = (typeof SEED_SOURCES)[number];

type ProviderCallOutcome = "live" | "cache" | "fallback" | "negative_cache";

type LegacyCandidateSource = "catalog_candidate" | "release_variant";

type EvidenceMode = "confirmed" | "policy" | "mixed";

export type CandidateSeed = {
    seedSource: SeedSource;
    seedScope?: SeedScope;
    source?: LegacyCandidateSource | SeedSource;
    canonicalId?: string | null;
    provider: IngestProvider;
    providerId: string;
    title: string;
    artist: string;
    coverUrl: string | null;
    releaseDate: Date | null;
    externalUrl: string | null;
    discoveredAt: Date;
    releaseType: "track" | "album" | "artist";
};

type ExistingVariant = {
    provider: IngestProvider;
    providerId: string;
    releaseItemId: string;
    updatedAt: Date;
    releaseItemUpdatedAt: Date;
};

type ReleaseVariantRow = {
    sourceProvider: string;
    sourceId: string;
    provider: string | null;
    providerId: string | null;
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

type AvailabilityRow = {
    provider: string;
    providerId: string;
    market: string;
    status: string;
    reason: string | null;
};

type IngestionEvidencePayload = {
    queries: string[];
    marketsChecked: string[];
    searchCount: {
        home: number;
        compare: Record<string, number>;
    };
    policyConfidence?: PolicyConfidence | null;
    bestMatchScore: {
        home: number;
        compare: Record<string, number>;
        otherProvider?: Record<string, number>;
    };
    matchedIds: {
        home: string[];
        compare: Record<string, string[]>;
        otherProvider?: Record<string, string[]>;
    };
};

type PolicyInferenceResult = {
    inferred: boolean;
    confidence: PolicyConfidence | null;
    reasonCodes: string[];
    decisionReason: string;
    policyScore: number;
    compareAvailabilityHits: number;
    homeSearchCount: number;
    compareSearchCount: Record<string, number>;
    otherProviderPresent: boolean;
    evidencePayload: IngestionEvidencePayload;
};

type MissingRowUpsertInput = {
    releaseItemId: string;
    homeMarket: string;
    compareMarketsKey: string;
    missingPlatforms: MissingPlatform[];
    evidenceMode: Exclude<EvidenceMode, "mixed">;
    evidenceReason: string | null;
    policyConfidence: PolicyConfidence | null;
    policyScore: number | null;
    evidencePayload: Prisma.InputJsonValue | null;
    score: number;
    source: string;
    computedAt: Date;
};

type ProviderPair = {
    provider: IngestProvider;
    providerId: string;
};

type SeedFetchOutput = {
    candidates: CandidateSeed[];
    providerCalls?: Array<{
        provider: IngestProvider;
        outcome: ProviderCallOutcome;
        count: number;
    }>;
};

type SeedFetchResult = CandidateSeed[] | SeedFetchOutput;

export interface MissingRuIngestionInput {
    daysBack: number;
    homeMarket: string;
    compareMarkets: string[];
    maxCandidates: number;
    maxPerSeed?: number;
    youtubeSeedConcurrency?: number;
    dryRun: boolean;
    requestId?: string;
}

export interface MissingRuIngestionMetrics {
    candidatesFetched: number;
    variantsUpserted: number;
    releasesUpserted: number;
    missingRowsUpserted: number;
    confirmedUpserted: number;
    policyUpserted: number;
    policyStrictMissingRate: number;
    purgedSyntheticIndexRows: number;
    skippedUnknownCount: number;
    durationMs: number;
}

export interface MissingRuIngestionResult extends MissingRuIngestionMetrics {
    dryRun: boolean;
    homeMarket: string;
    compareMarkets: string[];
    maxPerSeed: number;
    candidatesBySeedSource: Record<SeedSource, number>;
    processedByProvider: Record<IngestProvider, number>;
    strictMissingRate: number;
    policyConfidenceBreakdown: Record<PolicyConfidence, number>;
    policyConfidenceInferredBreakdown: Record<PolicyConfidence, number>;
    skippedUnknownRate: number;
    filteredSyntheticCandidates: number;
    filteredTestOnlyCandidates: number;
    policyGuardTriggered: boolean;
    providerStats: Record<IngestProvider, {
        fetchCount: number;
        cacheHit: number;
        cacheMiss: number;
    }>;
    providerCallStats: Record<IngestProvider, Record<ProviderCallOutcome, number>>;
}

export interface MissingRuIngestionDeps {
    fetchDbRecentCandidates(input: {
        windowStart: Date;
        limit: number;
        homeMarket: string;
        compareMarkets: string[];
    }): Promise<SeedFetchResult>;
    fetchDiscoveryFeedCandidates(input: {
        windowStart: Date;
        limit: number;
    }): Promise<SeedFetchResult>;
    fetchYouTubeSeedCandidates(input: {
        limit: number;
        homeMarket: string;
        compareMarkets: string[];
        concurrency: number;
    }): Promise<SeedFetchResult>;
    fetchYandexSeedCandidates(input: {
        limit: number;
        homeMarket: string;
        compareMarkets: string[];
        concurrency: number;
    }): Promise<SeedFetchResult>;
    fetchExistingVariants(input: {
        keys: ProviderPair[];
    }): Promise<ExistingVariant[]>;
    upsertCanonicalRelease(input: {
        candidate: CandidateSeed;
    }): Promise<string>;
    fetchReleasesByIds(input: {
        releaseItemIds: string[];
    }): Promise<ReleaseRow[]>;
    fetchAvailabilityRows(input: {
        pairs: ProviderPair[];
        markets: string[];
    }): Promise<AvailabilityRow[]>;
    searchProviderVariants(input: {
        provider: IngestProvider;
        query: string;
        market: string;
        compareMarkets: string[];
        limit: number;
    }): Promise<NormalizedReleaseVariant[]>;
    upsertMissingRow(input: MissingRowUpsertInput): Promise<void>;
    deleteMissingRow(input: {
        releaseItemId: string;
        homeMarket: string;
    }): Promise<void>;
}

const PROVIDER_TO_PLATFORM: Record<IngestProvider, MissingPlatform> = {
    youtube: "youtube_music",
    yandex: "yandex_music",
};

const FRESH_UPDATE_MS = 24 * 60 * 60 * 1000;
const RELEASE_DATE_BUCKET_MS = 14 * 24 * 60 * 60 * 1000;
const DEFAULT_YOUTUBE_SEED_CONCURRENCY = 2;
const MIN_YOUTUBE_SEED_CONCURRENCY = 1;
const MAX_YOUTUBE_SEED_CONCURRENCY = 6;
const DISCOVERY_SEED_SOURCES = ["charts", "new", "hot", "outside-home-new", "outside_home_new"] as const;
const POLICY_SEARCH_LIMIT = 12;
const POLICY_MAX_COMPARE_MARKETS = 3;
const POLICY_HIGH_HOME_MAX_SCORE = 0;
const POLICY_HIGH_COMPARE_FOUND_MIN_SCORE = 0.92;
const POLICY_MEDIUM_HOME_MAX_SCORE = 0.55;
const POLICY_MEDIUM_COMPARE_FOUND_MIN_SCORE = 0.90;
const POLICY_OTHER_PROVIDER_PRESENT_SCORE = 0.92;
const POLICY_QUERY_MAX_VARIANTS = 2;
const POLICY_BASELINE_SCORE = 0.6;
const POLICY_SCORE_WEIGHT = 0.4;
const POLICY_SAMPLE_SIZE = 200;
const POLICY_STRICT_MISSING_RATE_ANOMALY_THRESHOLD = 0.35;
const POLICY_UPSERT_CAP = 200;
const EVIDENCE_REASON_NOT_FOUND_IN_HOME_SEARCH = "NOT_FOUND_IN_HOME_SEARCH";
const EVIDENCE_REASON_FOUND_IN_COMPARE_SEARCH = "FOUND_IN_COMPARE_SEARCH";
const EVIDENCE_REASON_FOUND_ON_OTHER_PROVIDER = "FOUND_ON_OTHER_PROVIDER";
const EVIDENCE_REASON_REGION_BLOCKED = "REGION_BLOCKED";
const EVIDENCE_REASON_REGION_ALLOWED = "REGION_ALLOWED";
const POLICY_DECISION_HIGH = "POLICY_CONFIDENCE_HIGH";
const POLICY_DECISION_MEDIUM = "POLICY_CONFIDENCE_MEDIUM";
const POLICY_DECISION_REJECT_HOME_MATCH = "POLICY_HOME_MATCH_PRESENT";
const POLICY_DECISION_REJECT_COMPARE_SIGNAL = "POLICY_COMPARE_SIGNAL_INSUFFICIENT";
const POLICY_DECISION_REJECT_OTHER_PROVIDER = "POLICY_OTHER_PROVIDER_MISSING";
const POLICY_DECISION_REJECT_QUERIES = "POLICY_NO_QUERIES";
const POLICY_DECISION_REJECT_ANOMALY_GUARD = "POLICY_ANOMALY_GUARD_BLOCKED";
const POLICY_DECISION_REJECT_MEDIUM_DISABLED = "POLICY_MEDIUM_DISABLED";
const POLICY_DECISION_PROVIDER_DISABLED = "POLICY_PROVIDER_DISABLED";
const POLICY_DECISION_COMPARE_NOT_SUPPORTED = "POLICY_COMPARE_NOT_SUPPORTED";
const SYNTHETIC_MARKER_REGEX = /\b(synthetic|fixture|test)\b/i;
const PROVIDER_COMPARE_CAPABILITIES: Record<IngestProvider, PolicyCompareCapability> = {
    youtube: "SEARCH_WITH_AVAILABILITY_FALLBACK",
    yandex: "NOT_SUPPORTED",
};

type ParsedSeedQuery = {
    query: string;
    scope: SeedScope;
};

type PolicySampleRow = {
    releaseItemId: string;
    provider: IngestProvider;
    homeSearchCount: number;
    homeBestScore: number;
    compareSearchCount: Record<string, number>;
    compareBestScore: Record<string, number>;
    otherProviderPresent: boolean;
    indexed: boolean;
    reason: string;
    policyConfidence: PolicyConfidence | null;
};

const DEFAULT_YOUTUBE_SEED_QUERIES = [
    "new music releases",
    "official music videos",
    "top music charts",
    "viral music tracks",
    "live music sessions",
];

const DEFAULT_YANDEX_SEED_QUERIES = [
    "новые релизы",
    "музыкальные чарты",
    "тренды музыки",
    "популярные треки",
    "свежая музыка",
];

function parseSeedQueryValue(value: string, defaultScope: SeedScope = "PROD"): ParsedSeedQuery | null {
    const trimmed = value.trim();
    if (!trimmed) return null;

    const match = trimmed.match(/^TEST_ONLY[:\s]+(.+)$/i);
    if (match) {
        const query = match[1]?.trim();
        if (!query) return null;
        return {
            query,
            scope: "TEST_ONLY",
        };
    }

    return {
        query: trimmed,
        scope: defaultScope,
    };
}

function parseSeedQueries(raw: string | undefined, fallback: string[]): ParsedSeedQuery[] {
    const rawValues = raw
        ? raw
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean)
        : [...fallback];

    const parsed = rawValues
        .map((value) => parseSeedQueryValue(value))
        .filter((value): value is ParsedSeedQuery => Boolean(value));

    if (parsed.length === 0) {
        return fallback
            .map((value) => parseSeedQueryValue(value))
            .filter((value): value is ParsedSeedQuery => Boolean(value));
    }

    const unique = new Map<string, ParsedSeedQuery>();
    for (const item of parsed) {
        const key = `${item.scope}:${normalizeQueryToken(item.query)}`;
        if (!unique.has(key)) {
            unique.set(key, item);
        }
    }

    return Array.from(unique.values());
}

function resolveSeedQueriesForRuntime(items: ParsedSeedQuery[]): ParsedSeedQuery[] {
    if (process.env.NODE_ENV === "test") return items;
    return items.filter((item) => item.scope === "PROD");
}

function resolveYouTubeSeedQueries(): ParsedSeedQuery[] {
    return resolveSeedQueriesForRuntime(
        parseSeedQueries(process.env.MISSING_RU_YOUTUBE_SEED_QUERIES, DEFAULT_YOUTUBE_SEED_QUERIES)
    );
}

function resolveYandexSeedQueries(): ParsedSeedQuery[] {
    return resolveSeedQueriesForRuntime(
        parseSeedQueries(process.env.MISSING_RU_YANDEX_SEED_QUERIES, DEFAULT_YANDEX_SEED_QUERIES)
    );
}

function clampNumber(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    return Math.min(max, Math.max(min, Math.floor(value)));
}

function emptySeedSourceCounter(): Record<SeedSource, number> {
    return {
        db_recent: 0,
        discovery_feed: 0,
        youtube_seed: 0,
        yandex_seed: 0,
    };
}

function emptyProviderCallCounter(): Record<IngestProvider, Record<ProviderCallOutcome, number>> {
    return {
        youtube: {
            live: 0,
            cache: 0,
            fallback: 0,
            negative_cache: 0,
        },
        yandex: {
            live: 0,
            cache: 0,
            fallback: 0,
            negative_cache: 0,
        },
    };
}

function emptyProviderCounter(): Record<IngestProvider, number> {
    return {
        youtube: 0,
        yandex: 0,
    };
}

function emptyProviderStats(): MissingRuIngestionResult["providerStats"] {
    return {
        youtube: { fetchCount: 0, cacheHit: 0, cacheMiss: 0 },
        yandex: { fetchCount: 0, cacheHit: 0, cacheMiss: 0 },
    };
}

function normalizeReleaseType(value: string | undefined | null): "track" | "album" | "artist" {
    if (value === "track" || value === "album" || value === "artist") {
        return value;
    }
    return "track";
}

function normalizeSeedSource(value: CandidateSeed["source"] | undefined, fallback: SeedSource): SeedSource {
    if (!value) return fallback;
    if (value === "db_recent" || value === "discovery_feed" || value === "youtube_seed" || value === "yandex_seed") {
        return value;
    }
    if (value === "catalog_candidate") return "discovery_feed";
    if (value === "release_variant") return "db_recent";
    return fallback;
}

function mapVariantToSeed(input: {
    variant: NormalizedReleaseVariant;
    seedSource: SeedSource;
    seedScope?: SeedScope;
    discoveredAt: Date;
}): CandidateSeed | null {
    const provider = toIngestProvider(input.variant.provider ?? input.variant.sourceProvider);
    const providerId = input.variant.providerId ?? input.variant.sourceId;
    if (!provider || !providerId) return null;

    const releaseDate = input.variant.releaseYear && Number.isFinite(input.variant.releaseYear)
        ? new Date(Date.UTC(input.variant.releaseYear, 0, 1))
        : null;

    return {
        seedSource: input.seedSource,
        seedScope: input.seedScope ?? "PROD",
        provider,
        providerId,
        title: (input.variant.title ?? "").trim() || "Unknown title",
        artist: (input.variant.artist ?? "").trim() || "Unknown artist",
        coverUrl: input.variant.coverUrl ?? null,
        releaseDate,
        externalUrl: input.variant.externalUrl ?? input.variant.url ?? null,
        discoveredAt: input.discoveredAt,
        releaseType: normalizeReleaseType(input.variant.releaseType),
    };
}

function normalizeQueryToken(value: string): string {
    return value
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^\p{L}\p{N}\s]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function releaseDateBucket(value: Date | null): string {
    if (!value || Number.isNaN(value.getTime())) {
        return "unknown";
    }

    return String(Math.floor(value.getTime() / RELEASE_DATE_BUCKET_MS));
}

function candidateTextKey(candidate: CandidateSeed): string {
    return [
        normalizeQueryToken(candidate.artist),
        normalizeQueryToken(candidate.title),
        releaseDateBucket(candidate.releaseDate),
    ].join("|");
}

function normalizeSeedFetchResult(input: {
    seedSource: SeedSource;
    result: SeedFetchResult;
}): SeedFetchOutput {
    const output: SeedFetchOutput = Array.isArray(input.result)
        ? { candidates: input.result }
        : input.result;

    return {
        candidates: output.candidates.map((candidate) => ({
            ...candidate,
            seedSource: candidate.seedSource ?? normalizeSeedSource(candidate.source, input.seedSource),
            seedScope: candidate.seedScope ?? "PROD",
            releaseType: normalizeReleaseType(candidate.releaseType),
        })),
        providerCalls: output.providerCalls ?? [],
    };
}

function resolveProviderCallOutcome(variant: NormalizedReleaseVariant): ProviderCallOutcome {
    const degradedReason = variant.searchMeta?.degradedReason?.toUpperCase() ?? "";
    if (degradedReason.includes("NEGATIVE_CACHE")) {
        return "negative_cache";
    }

    if (variant.searchMeta?.dataSource === "cache") {
        return "cache";
    }

    if (variant.searchMeta?.dataSource === "db_fallback") {
        return "fallback";
    }

    return "live";
}

async function mapWithConcurrency<T, R>(
    values: T[],
    concurrency: number,
    mapper: (value: T, index: number) => Promise<R>
): Promise<R[]> {
    if (values.length === 0) return [];

    const results = new Array<R>(values.length);
    let index = 0;
    const workerCount = clampNumber(concurrency, 1, Math.max(1, values.length));

    const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
            const current = index;
            index += 1;
            if (current >= values.length) {
                return;
            }

            results[current] = await mapper(values[current], current);
        }
    });

    await Promise.all(workers);
    return results;
}

function toIngestProvider(value: string | null | undefined): IngestProvider | null {
    if (value === "youtube" || value === "yandex") {
        return value;
    }

    return null;
}

function normalizeMarketCode(value: string, fallback: string): string {
    const normalized = value.trim().toUpperCase();
    if (normalized.length !== 2) return fallback;
    return normalized;
}

function normalizeCompareMarkets(compareMarkets: string[]): string[] {
    const normalized = compareMarkets
        .map((market) => normalizeMarketCode(market, ""))
        .filter((market) => market.length === 2);

    const deduped = Array.from(new Set(normalized));
    return deduped.length > 0 ? deduped.sort() : ["US", "GB", "DE"];
}

function normalizeStatus(value: string | null | undefined): AvailabilityStatus {
    if (value === "AVAILABLE" || value === "UNAVAILABLE" || value === "UNKNOWN") {
        return value;
    }

    return "UNKNOWN";
}

function combineEvidence(modes: Array<Exclude<EvidenceMode, "mixed">>): EvidenceMode {
    if (modes.length === 0) return "confirmed";
    if (modes.includes("confirmed")) return "confirmed";
    return "policy";
}

function roundTo3(value: number): number {
    return Math.round(value * 1000) / 1000;
}

function normalizeFreeText(value: string | null | undefined): string {
    return normalizeText(value ?? "");
}

function containsSyntheticMarker(value: string | null | undefined): boolean {
    const normalized = normalizeQueryToken(value ?? "");
    if (!normalized) return false;
    return SYNTHETIC_MARKER_REGEX.test(normalized);
}

function isCandidateBlockedOutsideTests(candidate: CandidateSeed): {
    blocked: boolean;
    reason: "synthetic_marker" | "test_only_seed" | null;
} {
    if (process.env.NODE_ENV === "test") {
        return { blocked: false, reason: null };
    }

    if (candidate.seedScope === "TEST_ONLY") {
        return { blocked: true, reason: "test_only_seed" };
    }

    if (containsSyntheticMarker(candidate.title) || containsSyntheticMarker(candidate.artist)) {
        return { blocked: true, reason: "synthetic_marker" };
    }

    return { blocked: false, reason: null };
}

function shouldIndexPolicyMedium(): boolean {
    return process.env.MISSING_RU_POLICY_INCLUDE_MEDIUM === "1";
}

function readBooleanEnvFlag(value: string | undefined, fallback: boolean): boolean {
    if (typeof value !== "string") return fallback;
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "off"].includes(normalized)) return false;
    return fallback;
}

function isPolicyProviderEnabled(provider: IngestProvider): boolean {
    if (provider === "youtube") {
        return readBooleanEnvFlag(process.env.MISSING_RU_POLICY_ENABLE_YOUTUBE, true);
    }

    if (provider === "yandex") {
        return readBooleanEnvFlag(process.env.MISSING_RU_POLICY_ENABLE_YANDEX, false);
    }

    return false;
}

function createPolicyConfidenceCounter(): Record<PolicyConfidence, number> {
    return {
        HIGH: 0,
        MEDIUM: 0,
    };
}

function appendSampleWithReservoir(
    reservoir: PolicySampleRow[],
    sample: PolicySampleRow,
    seenSamples: number
): number {
    const nextSeen = seenSamples + 1;
    if (reservoir.length < POLICY_SAMPLE_SIZE) {
        reservoir.push(sample);
        return nextSeen;
    }

    const replacementIndex = Math.floor(Math.random() * nextSeen);
    if (replacementIndex < POLICY_SAMPLE_SIZE) {
        reservoir[replacementIndex] = sample;
    }
    return nextSeen;
}

function buildPolicyQueries(release: ReleaseRow): string[] {
    const candidates = [
        `${release.artist} ${release.title}`.trim(),
        release.title.trim(),
        release.artist.trim(),
    ].filter(Boolean);

    const deduped = Array.from(new Set(candidates.map((value) => normalizeQueryToken(value)).filter(Boolean)));
    return deduped.slice(0, POLICY_QUERY_MAX_VARIANTS);
}

function providerIdFromVariant(variant: NormalizedReleaseVariant): string {
    return variant.providerId ?? variant.sourceId ?? "";
}

function computePolicyVariantScore(input: {
    release: ReleaseRow;
    providerIds: Set<string>;
    variant: NormalizedReleaseVariant;
}): number {
    const providerId = providerIdFromVariant(input.variant);
    if (providerId && input.providerIds.has(providerId)) {
        return 1;
    }

    const releaseArtist = normalizeFreeText(input.release.artist);
    const releaseTitle = normalizeFreeText(input.release.title);
    const releaseLine = normalizeFreeText(`${input.release.artist} ${input.release.title}`);
    const variantArtist = normalizeFreeText(input.variant.artist);
    const variantTitle = normalizeFreeText(input.variant.title);
    const variantLine = normalizeFreeText(`${input.variant.artist ?? ""} ${input.variant.title ?? ""}`);

    const pairs: Array<[string, string]> = [
        [releaseLine, variantLine],
        [releaseTitle, variantTitle],
        [releaseArtist, variantArtist],
        [releaseTitle, variantLine],
        [releaseLine, variantTitle],
    ];

    let best = 0;
    for (const [left, right] of pairs) {
        if (!left || !right) continue;
        best = Math.max(best, fuzzyScore(left, right) / 100);
    }

    return roundTo3(Math.max(0, Math.min(1, best)));
}

function mapReasonToEnum(reason: string | null): string | null {
    if (!reason) return null;
    const normalized = reason.toUpperCase();
    if (normalized.includes("BLOCKED") || normalized.includes("NOT_ALLOWED")) return EVIDENCE_REASON_REGION_BLOCKED;
    if (normalized.includes("ALLOWED")) return EVIDENCE_REASON_REGION_ALLOWED;
    return null;
}

function addReasonEnumsFromAvailability(reasonCodes: Set<string>, reasons: string[]): void {
    for (const reason of reasons) {
        const code = mapReasonToEnum(reason);
        if (code) {
            reasonCodes.add(code);
        }
    }
}

async function runPolicyInference(input: {
    deps: MissingRuIngestionDeps;
    release: ReleaseRow;
    provider: IngestProvider;
    providerIds: string[];
    homeMarket: string;
    compareMarkets: string[];
    byProvider: Map<IngestProvider, string[]>;
    availability: Map<string, AvailabilityRow>;
    requestId?: string;
}): Promise<PolicyInferenceResult> {
    const providerIdsSet = new Set(input.providerIds);
    const queries = buildPolicyQueries(input.release);
    const compareMarkets = input.compareMarkets.slice(0, POLICY_MAX_COMPARE_MARKETS);
    const policyProviderEnabled = isPolicyProviderEnabled(input.provider);
    const compareCapability = PROVIDER_COMPARE_CAPABILITIES[input.provider];
    const zeroCompareScores = Object.fromEntries(compareMarkets.map((market) => [market, 0]));
    const zeroCompareIds = Object.fromEntries(compareMarkets.map((market) => [market, []]));
    const zeroCompareCounts = Object.fromEntries(compareMarkets.map((market) => [market, 0]));
    const emptyPayload: IngestionEvidencePayload = {
        queries,
        marketsChecked: [input.homeMarket, ...compareMarkets],
        searchCount: {
            home: 0,
            compare: zeroCompareCounts,
        },
        policyConfidence: null,
        bestMatchScore: {
            home: 0,
            compare: zeroCompareScores,
        },
        matchedIds: {
            home: [],
            compare: zeroCompareIds,
        },
    };

    if (queries.length === 0) {
        return {
            inferred: false,
            confidence: null,
            reasonCodes: [],
            decisionReason: POLICY_DECISION_REJECT_QUERIES,
            policyScore: 0,
            compareAvailabilityHits: 0,
            homeSearchCount: 0,
            compareSearchCount: zeroCompareCounts,
            otherProviderPresent: false,
            evidencePayload: emptyPayload,
        };
    }

    if (!policyProviderEnabled) {
        return {
            inferred: false,
            confidence: null,
            reasonCodes: [],
            decisionReason: POLICY_DECISION_PROVIDER_DISABLED,
            policyScore: 0,
            compareAvailabilityHits: 0,
            homeSearchCount: 0,
            compareSearchCount: zeroCompareCounts,
            otherProviderPresent: false,
            evidencePayload: emptyPayload,
        };
    }

    if (compareCapability === "NOT_SUPPORTED") {
        const probeQueries = queries.length > 0 ? queries : [""];
        for (const market of compareMarkets) {
            for (const query of probeQueries) {
                logger.info("Missing RU policy compare probe", {
                    requestId: input.requestId,
                    releaseItemId: input.release.id,
                    provider: input.provider,
                    market,
                    query,
                    rawResultCount: 0,
                    bestMatchScore: 0,
                    chosenMatchId: null,
                    reason: "NOT_SUPPORTED",
                });
            }
        }
        return {
            inferred: false,
            confidence: null,
            reasonCodes: [],
            decisionReason: POLICY_DECISION_COMPARE_NOT_SUPPORTED,
            policyScore: 0,
            compareAvailabilityHits: 0,
            homeSearchCount: 0,
            compareSearchCount: zeroCompareCounts,
            otherProviderPresent: false,
            evidencePayload: emptyPayload,
        };
    }

    const homeMatches = new Map<string, number>();
    let bestHomeScore = 0;
    let homeSearchCount = 0;

    for (const query of queries) {
        const variants = await input.deps.searchProviderVariants({
            provider: input.provider,
            query,
            market: input.homeMarket,
            compareMarkets,
            limit: POLICY_SEARCH_LIMIT,
        }).catch(() => []);
        homeSearchCount += variants.length;

        for (const variant of variants) {
            const variantId = providerIdFromVariant(variant);
            if (!variantId) continue;

            const score = computePolicyVariantScore({
                release: input.release,
                providerIds: providerIdsSet,
                variant,
            });

            bestHomeScore = Math.max(bestHomeScore, score);
            const current = homeMatches.get(variantId) ?? 0;
            if (score > current) {
                homeMatches.set(variantId, score);
            }
        }
    }

    const homeMatchedIds = Array.from(homeMatches.entries())
        .filter(([, score]) => score >= POLICY_MEDIUM_HOME_MAX_SCORE)
        .map(([providerId]) => providerId);
    const homeNotFoundForHigh = bestHomeScore <= POLICY_HIGH_HOME_MAX_SCORE;
    const homeLowForMedium = bestHomeScore < POLICY_MEDIUM_HOME_MAX_SCORE;
    const homeAvailabilityEvidenceUnavailable = input.providerIds.some((providerId) => {
        const row = input.availability.get(availabilityKey(input.provider, providerId, input.homeMarket));
        return normalizeStatus(row?.status) === "UNAVAILABLE";
    });

    const compareSearchBestScores: Record<string, number> = {};
    const compareCombinedScores: Record<string, number> = {};
    const compareMatchedIds: Record<string, string[]> = {};
    const compareSearchCount: Record<string, number> = {};
    const compareHighMatchedIds: Record<string, string[]> = {};
    let compareAvailabilityHits = 0;
    let compareAvailabilityEvidenceMarkets = 0;

    for (const market of compareMarkets) {
        const marketMatches = new Map<string, number>();
        let bestMarketSearchScore = 0;
        compareSearchCount[market] = 0;

        for (const query of queries) {
            const variants = await input.deps.searchProviderVariants({
                provider: input.provider,
                query,
                market,
                compareMarkets,
                limit: POLICY_SEARCH_LIMIT,
            }).catch(() => []);
            compareSearchCount[market] += variants.length;
            let bestQueryScore = 0;
            let bestQueryMatchId: string | null = null;

            for (const variant of variants) {
                const variantId = providerIdFromVariant(variant);
                if (!variantId) continue;

                const score = computePolicyVariantScore({
                    release: input.release,
                    providerIds: providerIdsSet,
                    variant,
                });
                if (score > bestQueryScore) {
                    bestQueryScore = score;
                    bestQueryMatchId = variantId;
                }
                bestMarketSearchScore = Math.max(bestMarketSearchScore, score);
                const current = marketMatches.get(variantId) ?? 0;
                if (score > current) {
                    marketMatches.set(variantId, score);
                }
            }

            logger.info("Missing RU policy compare probe", {
                requestId: input.requestId,
                releaseItemId: input.release.id,
                provider: input.provider,
                market,
                query,
                rawResultCount: variants.length,
                bestMatchScore: roundTo3(bestQueryScore),
                chosenMatchId: bestQueryMatchId,
            });
        }

        compareSearchBestScores[market] = roundTo3(bestMarketSearchScore);
        const availabilitySignal = getAvailabilitySummary({
            provider: input.provider,
            providerIds: input.providerIds,
            market,
            availability: input.availability,
        }).status === "AVAILABLE"
            ? 1
            : 0;
        if (availabilitySignal > 0) {
            compareAvailabilityEvidenceMarkets += 1;
        }

        const combinedSignal = roundTo3(Math.max(compareSearchBestScores[market], availabilitySignal));
        compareCombinedScores[market] = combinedSignal;
        compareMatchedIds[market] = Array.from(marketMatches.entries())
            .filter(([, score]) => score >= POLICY_MEDIUM_COMPARE_FOUND_MIN_SCORE)
            .map(([providerId]) => providerId);
        compareHighMatchedIds[market] = Array.from(marketMatches.entries())
            .filter(([, score]) => score >= POLICY_HIGH_COMPARE_FOUND_MIN_SCORE)
            .map(([providerId]) => providerId);
        if (combinedSignal >= POLICY_MEDIUM_COMPARE_FOUND_MIN_SCORE) {
            compareAvailabilityHits += 1;
        }
        if (combinedSignal > 0) {
            logger.metric("policy_compare_signal_nonzero_count", 1, {
                provider: input.provider,
                market,
            });
        }
    }

    const maxCombinedCompareScore = Math.max(0, ...Object.values(compareCombinedScores));

    const otherProviderScores: Record<string, number> = {};
    const otherProviderMatchedIds: Record<string, string[]> = {};
    for (const otherProvider of SUPPORTED_PROVIDERS) {
        if (otherProvider === input.provider) continue;
        const ids = input.byProvider.get(otherProvider) ?? [];
        if (ids.length === 0) continue;
        otherProviderScores[otherProvider] = POLICY_OTHER_PROVIDER_PRESENT_SCORE;
        otherProviderMatchedIds[otherProvider] = ids;
    }

    const foundOnOtherProvider = Object.keys(otherProviderScores).length > 0;
    const compareIdMarketCounts = new Map<string, number>();
    for (const ids of Object.values(compareHighMatchedIds)) {
        for (const id of ids) {
            compareIdMarketCounts.set(id, (compareIdMarketCounts.get(id) ?? 0) + 1);
        }
    }
    const stableCompareMatchedIds = Array.from(compareIdMarketCounts.entries())
        .filter(([, marketCount]) => marketCount >= 2)
        .map(([id]) => id);
    const hasStableCompareIds = stableCompareMatchedIds.length > 0;
    const hasYouTubeAvailabilityFallbackForHigh = input.provider === "youtube"
        && compareAvailabilityEvidenceMarkets >= 2
        && homeAvailabilityEvidenceUnavailable;

    const isHigh = homeNotFoundForHigh
        && maxCombinedCompareScore >= POLICY_HIGH_COMPARE_FOUND_MIN_SCORE
        && (hasStableCompareIds || hasYouTubeAvailabilityFallbackForHigh);
    const isMedium = !isHigh
        && homeLowForMedium
        && maxCombinedCompareScore >= POLICY_MEDIUM_COMPARE_FOUND_MIN_SCORE
        && foundOnOtherProvider;
    const confidence: PolicyConfidence | null = isHigh ? "HIGH" : isMedium ? "MEDIUM" : null;
    const inferred = Boolean(confidence);

    const reasonCodes: string[] = [];
    if (homeLowForMedium) reasonCodes.push(EVIDENCE_REASON_NOT_FOUND_IN_HOME_SEARCH);
    if (maxCombinedCompareScore >= POLICY_MEDIUM_COMPARE_FOUND_MIN_SCORE) {
        reasonCodes.push(EVIDENCE_REASON_FOUND_IN_COMPARE_SEARCH);
    }
    if (foundOnOtherProvider) reasonCodes.push(EVIDENCE_REASON_FOUND_ON_OTHER_PROVIDER);

    let decisionReason = POLICY_DECISION_REJECT_COMPARE_SIGNAL;
    if (isHigh) {
        decisionReason = POLICY_DECISION_HIGH;
    } else if (isMedium) {
        decisionReason = POLICY_DECISION_MEDIUM;
    } else if (!homeLowForMedium) {
        decisionReason = POLICY_DECISION_REJECT_HOME_MATCH;
    } else if (maxCombinedCompareScore < POLICY_MEDIUM_COMPARE_FOUND_MIN_SCORE) {
        decisionReason = POLICY_DECISION_REJECT_COMPARE_SIGNAL;
    } else if (!foundOnOtherProvider) {
        decisionReason = POLICY_DECISION_REJECT_OTHER_PROVIDER;
    }

    const strongestSignal = Math.max(
        ...Object.values(compareCombinedScores),
        ...Object.values(otherProviderScores),
        0
    );
    const confidenceBonus = confidence === "HIGH" ? 0.1 : confidence === "MEDIUM" ? 0.05 : 0;
    const policyScore = inferred
        ? roundTo3(Math.min(1, POLICY_BASELINE_SCORE + strongestSignal * POLICY_SCORE_WEIGHT + confidenceBonus))
        : 0;

    return {
        inferred,
        confidence,
        reasonCodes,
        decisionReason,
        policyScore,
        compareAvailabilityHits,
        homeSearchCount,
        compareSearchCount,
        otherProviderPresent: foundOnOtherProvider,
        evidencePayload: {
            queries,
            marketsChecked: [input.homeMarket, ...compareMarkets],
            searchCount: {
                home: homeSearchCount,
                compare: compareSearchCount,
            },
            policyConfidence: confidence,
            bestMatchScore: {
                home: roundTo3(bestHomeScore),
                compare: compareCombinedScores,
                otherProvider: Object.keys(otherProviderScores).length > 0 ? otherProviderScores : undefined,
            },
            matchedIds: {
                home: homeMatchedIds,
                compare: compareMatchedIds,
                otherProvider: Object.keys(otherProviderMatchedIds).length > 0 ? otherProviderMatchedIds : undefined,
            },
        },
    };
}

function safeDate(value: Date | null | undefined, fallback: Date): Date {
    if (!value || Number.isNaN(value.getTime())) {
        return fallback;
    }

    return value;
}

function providerPairKey(provider: IngestProvider, providerId: string): string {
    return `${provider}:${providerId}`;
}

function availabilityKey(provider: IngestProvider, providerId: string, market: string): string {
    return `${provider}:${providerId}:${market.toUpperCase()}`;
}

function getAvailabilitySummary(input: {
    provider: IngestProvider;
    providerIds: string[];
    market: string;
    availability: Map<string, AvailabilityRow>;
}): { status: AvailabilityStatus; reasons: string[] } {
    const statuses: AvailabilityStatus[] = [];
    const reasons: string[] = [];

    for (const providerId of input.providerIds) {
        const row = input.availability.get(availabilityKey(input.provider, providerId, input.market));
        if (!row) continue;

        const status = normalizeStatus(row.status);
        statuses.push(status);

        if (row.reason) {
            reasons.push(row.reason);
        }
    }

    if (statuses.includes("AVAILABLE")) {
        return {
            status: "AVAILABLE",
            reasons,
        };
    }

    if (statuses.length > 0 && statuses.every((status) => status === "UNAVAILABLE")) {
        return {
            status: "UNAVAILABLE",
            reasons,
        };
    }

    return {
        status: "UNKNOWN",
        reasons,
    };
}

function buildNormalizedVariant(input: {
    provider: IngestProvider;
    providerId: string;
    title: string;
    artist: string;
    coverUrl: string | null;
    externalUrl: string | null;
    releaseType: "track" | "album" | "artist";
}): NormalizedReleaseVariant {
    const defaultUrl = input.provider === "youtube"
        ? `https://www.youtube.com/watch?v=${input.providerId}`
        : `https://music.yandex.ru/track/${input.providerId}`;

    return {
        sourceProvider: input.provider,
        sourceId: input.providerId,
        provider: input.provider,
        providerId: input.providerId,
        externalUrl: input.externalUrl ?? defaultUrl,
        url: input.externalUrl ?? defaultUrl,
        embedUrl: input.provider === "youtube"
            ? `https://www.youtube.com/embed/${input.providerId}?autoplay=0`
            : null,
        previewUrl: null,
        previewKind: "NONE",
        title: input.title,
        artist: input.artist,
        coverUrl: input.coverUrl,
        releaseType: input.releaseType,
        isPlayable: input.provider === "youtube",
    };
}

function createUnifiedRelease(candidate: CandidateSeed): UnifiedReleaseItem {
    const variant = buildNormalizedVariant({
        provider: candidate.provider,
        providerId: candidate.providerId,
        title: candidate.title,
        artist: candidate.artist,
        coverUrl: candidate.coverUrl,
        externalUrl: candidate.externalUrl,
        releaseType: candidate.releaseType,
    });

    const deduped = deduplicateVariants([variant]);
    const item = deduped.items[0];

    if (item) {
        item.releaseType = candidate.releaseType;
        return item;
    }

    return {
        id: `ingest_${candidate.provider}_${candidate.providerId}`,
        canonicalTitle: candidate.title,
        canonicalArtist: candidate.artist,
        coverUrl: candidate.coverUrl,
        variants: [variant],
        releaseType: candidate.releaseType,
    };
}

function chunk<T>(values: T[], size: number): T[][] {
    if (values.length === 0) return [];

    const chunks: T[][] = [];
    for (let i = 0; i < values.length; i += size) {
        chunks.push(values.slice(i, i + size));
    }

    return chunks;
}

const defaultDeps: MissingRuIngestionDeps = {
    async fetchDbRecentCandidates(input) {
        const recentRows = await prisma.releaseSourceVariant.findMany({
            where: {
                OR: [
                    { provider: { in: [...SUPPORTED_PROVIDERS] } },
                    { sourceProvider: { in: [...SUPPORTED_PROVIDERS] } },
                ],
                releaseItem: {
                    OR: [
                        { updatedAt: { gte: input.windowStart } },
                        { createdAt: { gte: input.windowStart } },
                        { release: { gte: input.windowStart } },
                    ],
                },
            },
            orderBy: [
                { updatedAt: "desc" },
                { id: "asc" },
            ],
            take: input.limit,
            select: {
                provider: true,
                providerId: true,
                sourceProvider: true,
                sourceId: true,
                externalUrl: true,
                url: true,
                title: true,
                artist: true,
                coverUrl: true,
                updatedAt: true,
                releaseItemId: true,
                releaseItem: {
                    select: {
                        title: true,
                        artist: true,
                        coverUrl: true,
                        release: true,
                        createdAt: true,
                    },
                },
            },
        });

        const compareMarkets = input.compareMarkets
            .map((market) => normalizeMarketCode(market, ""))
            .filter((market) => market.length === 2);

        const strictAvailabilityRows = compareMarkets.length > 0
            ? await prisma.$queryRaw<Array<{
                canonicalId: string;
                provider: string;
                providerId: string;
                title: string;
                artist: string;
                coverUrl: string | null;
                releaseDate: Date | string | null;
                externalUrl: string | null;
                discoveredAt: Date | string;
            }>>(Prisma.sql`
                SELECT DISTINCT ON (rsv.provider_key, rsv.provider_id)
                    rsv."releaseItemId" AS "canonicalId",
                    rsv.provider_key AS provider,
                    rsv.provider_id AS "providerId",
                    COALESCE(rsv.title, ri.title) AS title,
                    COALESCE(rsv.artist, ri.artist) AS artist,
                    COALESCE(rsv."coverUrl", ri."coverUrl") AS "coverUrl",
                    COALESCE(ri.release, ri."createdAt") AS "releaseDate",
                    COALESCE(rsv."externalUrl", rsv.url) AS "externalUrl",
                    GREATEST(ru."checkedAt", cmp."checkedAt") AS "discoveredAt"
                FROM (
                    SELECT
                        "releaseItemId",
                        COALESCE(provider, "sourceProvider") AS provider_key,
                        COALESCE("providerId", "sourceId") AS provider_id,
                        title,
                        artist,
                        "coverUrl",
                        "externalUrl",
                        url
                    FROM "ReleaseSourceVariant"
                ) AS rsv
                JOIN "ReleaseItem" ri
                    ON ri.id = rsv."releaseItemId"
                JOIN "AvailabilityCache" ru
                    ON ru.provider = rsv.provider_key
                    AND ru."providerId" = rsv.provider_id
                    AND ru.market = ${input.homeMarket}
                    AND ru.status = 'UNAVAILABLE'
                JOIN "AvailabilityCache" cmp
                    ON cmp.provider = rsv.provider_key
                    AND cmp."providerId" = rsv.provider_id
                    AND cmp.market IN (${Prisma.join(compareMarkets)})
                    AND cmp.status = 'AVAILABLE'
                WHERE rsv.provider_key IN ('youtube', 'yandex')
                    AND GREATEST(ru."checkedAt", cmp."checkedAt") >= ${input.windowStart}
                ORDER BY rsv.provider_key, rsv.provider_id, GREATEST(ru."checkedAt", cmp."checkedAt") DESC
                LIMIT ${input.limit}
            `)
            : [];

        const recentCandidates: CandidateSeed[] = [];
        for (const row of recentRows) {
            const provider = toIngestProvider(row.provider ?? row.sourceProvider);
            const providerId = row.providerId ?? row.sourceId;
            if (!provider || !providerId) continue;

            recentCandidates.push({
                seedSource: "db_recent",
                canonicalId: row.releaseItemId,
                provider,
                providerId,
                title: row.title ?? row.releaseItem.title,
                artist: row.artist ?? row.releaseItem.artist,
                coverUrl: row.coverUrl ?? row.releaseItem.coverUrl,
                releaseDate: row.releaseItem.release ?? row.releaseItem.createdAt,
                externalUrl: row.externalUrl ?? row.url,
                discoveredAt: row.updatedAt,
                releaseType: "track",
            });
        }

        const strictCandidates: CandidateSeed[] = [];
        for (const row of strictAvailabilityRows) {
            const provider = toIngestProvider(row.provider);
            if (!provider || !row.providerId) continue;

            const releaseDate = row.releaseDate ? new Date(row.releaseDate) : null;
            const discoveredAt = new Date(row.discoveredAt);
            strictCandidates.push({
                seedSource: "db_recent",
                canonicalId: row.canonicalId,
                provider,
                providerId: row.providerId,
                title: row.title,
                artist: row.artist,
                coverUrl: row.coverUrl,
                releaseDate: releaseDate && !Number.isNaN(releaseDate.getTime()) ? releaseDate : null,
                externalUrl: row.externalUrl,
                discoveredAt: !Number.isNaN(discoveredAt.getTime()) ? discoveredAt : new Date(),
                releaseType: "track",
            });
        }

        const candidates = [...strictCandidates, ...recentCandidates]
            .sort((left, right) => right.discoveredAt.getTime() - left.discoveredAt.getTime());
        const unique = new Map<string, CandidateSeed>();
        for (const candidate of candidates) {
            const key = providerPairKey(candidate.provider, candidate.providerId);
            if (unique.has(key)) continue;
            unique.set(key, candidate);
            if (unique.size >= input.limit) break;
        }

        return {
            candidates: Array.from(unique.values()),
        };
    },

    async fetchDiscoveryFeedCandidates(input) {
        const rows = await prisma.catalogCandidate.findMany({
            where: {
                provider: { in: [...SUPPORTED_PROVIDERS] },
                discoveredAt: { gte: input.windowStart },
                discoveredFrom: { in: [...DISCOVERY_SEED_SOURCES] },
            },
            orderBy: [
                { discoveredAt: "desc" },
                { id: "asc" },
            ],
            take: input.limit,
            select: {
                provider: true,
                externalId: true,
                title: true,
                artist: true,
                releaseDate: true,
                discoveredAt: true,
            },
        });

        const candidates: CandidateSeed[] = [];
        for (const row of rows) {
            const provider = toIngestProvider(row.provider);
            if (!provider) continue;

            candidates.push({
                seedSource: "discovery_feed",
                provider,
                providerId: row.externalId,
                title: row.title,
                artist: row.artist,
                coverUrl: null,
                releaseDate: row.releaseDate,
                externalUrl: provider === "youtube"
                    ? `https://www.youtube.com/watch?v=${row.externalId}`
                    : `https://music.yandex.ru/track/${row.externalId}`,
                discoveredAt: row.discoveredAt,
                releaseType: "track",
            });
        }

        return {
            candidates,
        };
    },

    async fetchYouTubeSeedCandidates(input) {
        const adapter = getCatalogAdapter("youtube");
        const queries = resolveYouTubeSeedQueries();
        if (queries.length === 0) {
            return {
                candidates: [],
                providerCalls: [],
            };
        }
        const perQueryLimit = Math.max(1, Math.ceil(input.limit / Math.max(1, queries.length)));
        const discoveredAt = new Date();

        const providerCallTotals: Record<ProviderCallOutcome, number> = {
            live: 0,
            cache: 0,
            fallback: 0,
            negative_cache: 0,
        };

        const settled = await mapWithConcurrency(
            queries,
            clampNumber(input.concurrency, MIN_YOUTUBE_SEED_CONCURRENCY, MAX_YOUTUBE_SEED_CONCURRENCY),
            async (seedQuery): Promise<CandidateSeed[]> => {
                try {
                    const variants = await adapter.search(
                        seedQuery.query,
                        ["track"],
                        input.homeMarket,
                        perQueryLimit,
                        {
                            homeMarket: input.homeMarket,
                            compareMarkets: input.compareMarkets,
                        }
                    );

                    if (variants.length === 0) {
                        providerCallTotals.live += 1;
                        return [];
                    }

                    const outcome = resolveProviderCallOutcome(variants[0] as NormalizedReleaseVariant);
                    providerCallTotals[outcome] += 1;

                    const mapped: CandidateSeed[] = [];
                    for (const variant of variants) {
                        const candidate = mapVariantToSeed({
                            variant: variant as NormalizedReleaseVariant,
                            seedSource: "youtube_seed",
                            seedScope: seedQuery.scope,
                            discoveredAt,
                        });
                        if (candidate) {
                            mapped.push(candidate);
                        }
                    }

                    return mapped;
                } catch (error) {
                    logger.warn("Missing RU youtube seed query failed", {
                        query: seedQuery.query,
                        error: error instanceof Error ? error.message : String(error),
                    });
                    providerCallTotals.live += 1;
                    return [];
                }
            }
        );

        return {
            candidates: settled.flat().slice(0, input.limit),
            providerCalls: Object.entries(providerCallTotals)
                .filter(([, count]) => count > 0)
                .map(([outcome, count]) => ({
                    provider: "youtube" as const,
                    outcome: outcome as ProviderCallOutcome,
                    count,
                })),
        };
    },

    async fetchYandexSeedCandidates(input) {
        const adapter = getCatalogAdapter("yandex");
        const queries = resolveYandexSeedQueries();
        if (queries.length === 0) {
            return {
                candidates: [],
                providerCalls: [],
            };
        }
        const perQueryLimit = Math.max(1, Math.ceil(input.limit / Math.max(1, queries.length)));
        const discoveredAt = new Date();
        const concurrency = clampNumber(input.concurrency, 1, 8);

        const settled = await mapWithConcurrency(
            queries,
            concurrency,
            async (seedQuery): Promise<CandidateSeed[]> => {
                try {
                    const variants = await adapter.search(
                        seedQuery.query,
                        ["track"],
                        input.homeMarket,
                        perQueryLimit,
                        {
                            homeMarket: input.homeMarket,
                            compareMarkets: input.compareMarkets,
                        }
                    );

                    const mapped: CandidateSeed[] = [];
                    for (const variant of variants) {
                        const candidate = mapVariantToSeed({
                            variant: variant as NormalizedReleaseVariant,
                            seedSource: "yandex_seed",
                            seedScope: seedQuery.scope,
                            discoveredAt,
                        });
                        if (candidate) {
                            mapped.push(candidate);
                        }
                    }

                    return mapped;
                } catch (error) {
                    logger.warn("Missing RU yandex seed query failed", {
                        query: seedQuery.query,
                        error: error instanceof Error ? error.message : String(error),
                    });
                    return [];
                }
            }
        );

        return {
            candidates: settled.flat().slice(0, input.limit),
            providerCalls: [
                {
                    provider: "yandex",
                    outcome: "live",
                    count: queries.length,
                },
            ],
        };
    },

    async fetchExistingVariants(input) {
        if (input.keys.length === 0) return [];

        const rows: ExistingVariant[] = [];
        for (const group of chunk(input.keys, 200)) {
            const chunkRows = await prisma.releaseSourceVariant.findMany({
                where: {
                    OR: group.flatMap((key) => ([
                        {
                            provider: key.provider,
                            providerId: key.providerId,
                        },
                        {
                            sourceProvider: key.provider,
                            sourceId: key.providerId,
                        },
                    ])),
                },
                select: {
                    provider: true,
                    providerId: true,
                    sourceProvider: true,
                    sourceId: true,
                    releaseItemId: true,
                    updatedAt: true,
                    releaseItem: {
                        select: {
                            updatedAt: true,
                        },
                    },
                },
            });

            for (const row of chunkRows) {
                const provider = toIngestProvider(row.provider ?? row.sourceProvider);
                const providerId = row.providerId ?? row.sourceId;
                if (!provider || !providerId) continue;

                rows.push({
                    provider,
                    providerId,
                    releaseItemId: row.releaseItemId,
                    updatedAt: row.updatedAt,
                    releaseItemUpdatedAt: row.releaseItem.updatedAt,
                });
            }
        }

        return rows;
    },

    async upsertCanonicalRelease(input) {
        return upsertReleaseItem(createUnifiedRelease(input.candidate));
    },

    async fetchReleasesByIds(input) {
        if (input.releaseItemIds.length === 0) return [];

        return prisma.releaseItem.findMany({
            where: {
                id: { in: input.releaseItemIds },
            },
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
                    },
                },
            },
        });
    },

    async fetchAvailabilityRows(input) {
        if (input.pairs.length === 0 || input.markets.length === 0) return [];

        const rows: AvailabilityRow[] = [];
        for (const group of chunk(input.pairs, 200)) {
            const chunkRows = await prisma.availabilityCache.findMany({
                where: {
                    market: { in: input.markets },
                    OR: group.map((pair) => ({
                        provider: pair.provider,
                        providerId: pair.providerId,
                    })),
                },
                select: {
                    provider: true,
                    providerId: true,
                    market: true,
                    status: true,
                    reason: true,
                },
            });

            rows.push(...chunkRows);
        }

        return rows;
    },

    async searchProviderVariants(input) {
        const adapter = getCatalogAdapter(input.provider);
        const variants = await adapter.search(
            input.query,
            ["track"],
            input.market,
            input.limit,
            {
                homeMarket: input.market,
                compareMarkets: input.compareMarkets,
            }
        );

        return variants as NormalizedReleaseVariant[];
    },

    async upsertMissingRow(input) {
        const now = input.computedAt;

        await prisma.missingInMarket.upsert({
            where: {
                releaseItemId_homeMarket: {
                    releaseItemId: input.releaseItemId,
                    homeMarket: input.homeMarket,
                },
            },
            update: {
                compareMarketsKey: input.compareMarketsKey,
                missingPlatforms: input.missingPlatforms,
                evidenceMode: input.evidenceMode,
                evidenceReason: input.evidenceReason,
                policyConfidence: input.policyConfidence,
                policyScore: input.policyScore,
                evidencePayload: input.evidencePayload ?? Prisma.DbNull,
                computedAt: now,
                score: input.score,
                lastSeenAt: now,
                source: input.source,
            },
            create: {
                id: crypto.randomUUID(),
                releaseItemId: input.releaseItemId,
                homeMarket: input.homeMarket,
                compareMarketsKey: input.compareMarketsKey,
                missingPlatforms: input.missingPlatforms,
                evidenceMode: input.evidenceMode,
                evidenceReason: input.evidenceReason,
                policyConfidence: input.policyConfidence,
                policyScore: input.policyScore,
                evidencePayload: input.evidencePayload ?? Prisma.DbNull,
                computedAt: now,
                score: input.score,
                firstSeenAt: now,
                lastSeenAt: now,
                source: input.source,
            },
        });
    },

    async deleteMissingRow(input) {
        await prisma.missingInMarket.delete({
            where: {
                releaseItemId_homeMarket: {
                    releaseItemId: input.releaseItemId,
                    homeMarket: input.homeMarket,
                },
            },
        }).catch(() => undefined);
    },
};

export function buildCandidatePool(input: {
    seedsBySource: Record<SeedSource, CandidateSeed[]>;
    maxCandidates: number;
    maxPerSeed: number;
}): {
    candidates: CandidateSeed[];
    candidatesBySeedSource: Record<SeedSource, number>;
} {
    const orderedSources: SeedSource[] = ["db_recent", "discovery_feed", "youtube_seed", "yandex_seed"];
    const sortedBuckets = new Map<SeedSource, CandidateSeed[]>();
    const cursors = new Map<SeedSource, number>();
    const selectedBySource = emptySeedSourceCounter();

    for (const seedSource of orderedSources) {
        const sorted = [...(input.seedsBySource[seedSource] ?? [])].sort((left, right) => {
            const dateDelta = right.discoveredAt.getTime() - left.discoveredAt.getTime();
            if (dateDelta !== 0) return dateDelta;

            const providerDelta = left.provider.localeCompare(right.provider);
            if (providerDelta !== 0) return providerDelta;

            const idDelta = left.providerId.localeCompare(right.providerId);
            if (idDelta !== 0) return idDelta;

            const titleDelta = left.title.localeCompare(right.title);
            if (titleDelta !== 0) return titleDelta;

            return left.artist.localeCompare(right.artist);
        });

        sortedBuckets.set(seedSource, sorted);
        cursors.set(seedSource, 0);
    }

    const uniqueByProviderPair = new Set<string>();
    const uniqueByCanonical = new Set<string>();
    const uniqueByTextBucket = new Set<string>();
    const pooled: CandidateSeed[] = [];

    while (pooled.length < input.maxCandidates) {
        let progressed = false;

        for (const seedSource of orderedSources) {
            if (pooled.length >= input.maxCandidates) break;
            if (selectedBySource[seedSource] >= input.maxPerSeed) continue;

            const bucket = sortedBuckets.get(seedSource) ?? [];
            let cursor = cursors.get(seedSource) ?? 0;

            while (cursor < bucket.length) {
                const candidate = bucket[cursor];
                cursor += 1;
                progressed = true;

                const providerKey = providerPairKey(candidate.provider, candidate.providerId);
                if (uniqueByProviderPair.has(providerKey)) {
                    continue;
                }

                if (candidate.canonicalId) {
                    const canonicalKey = candidate.canonicalId.trim();
                    if (canonicalKey && uniqueByCanonical.has(canonicalKey)) {
                        continue;
                    }
                    if (canonicalKey) {
                        uniqueByCanonical.add(canonicalKey);
                    }
                } else {
                    const textKey = candidateTextKey(candidate);
                    if (textKey && uniqueByTextBucket.has(textKey)) {
                        continue;
                    }
                    if (textKey) {
                        uniqueByTextBucket.add(textKey);
                    }
                }

                uniqueByProviderPair.add(providerKey);
                selectedBySource[seedSource] += 1;
                pooled.push({
                    ...candidate,
                    seedSource,
                });
                break;
            }

            cursors.set(seedSource, cursor);
        }

        if (!progressed) {
            break;
        }
    }

    return {
        candidates: pooled,
        candidatesBySeedSource: selectedBySource,
    };
}

function collectProviderIdsByRelease(release: ReleaseRow): Map<IngestProvider, string[]> {
    const byProvider = new Map<IngestProvider, Set<string>>();

    for (const variant of release.variants) {
        const provider = toIngestProvider(variant.provider ?? variant.sourceProvider);
        const providerId = variant.providerId ?? variant.sourceId;
        if (!provider || !providerId) continue;

        const bucket = byProvider.get(provider) ?? new Set<string>();
        bucket.add(providerId);
        byProvider.set(provider, bucket);
    }

    return new Map(
        Array.from(byProvider.entries())
            .map(([provider, ids]) => [provider, Array.from(ids).sort()] as const)
    );
}

function computeScore(input: {
    missingPlatforms: MissingPlatform[];
    compareMarkets: string[];
    compareAvailabilityHits: number;
}): number {
    if (input.missingPlatforms.length === 0) return 0;

    const compareSlots = Math.max(1, input.missingPlatforms.length * Math.max(1, input.compareMarkets.length));
    const compareRatio = Math.max(0, Math.min(1, input.compareAvailabilityHits / compareSlots));
    const base = 0.55;
    const missingWeight = Math.min(0.3, input.missingPlatforms.length * 0.15);
    const compareWeight = 0.15 * compareRatio;

    return Math.round(Math.min(1, base + missingWeight + compareWeight) * 1000) / 1000;
}

export async function runMissingRuIngestion(
    input: MissingRuIngestionInput,
    overrides: Partial<MissingRuIngestionDeps> = {}
): Promise<MissingRuIngestionResult> {
    const deps: MissingRuIngestionDeps = {
        ...defaultDeps,
        ...overrides,
    };

    const startedAt = Date.now();
    const homeMarket = normalizeMarketCode(input.homeMarket, "RU");
    const compareMarkets = normalizeCompareMarkets(input.compareMarkets);
    const compareMarketsKey = compareMarkets.join(",");
    const windowStart = new Date(Date.now() - Math.max(1, input.daysBack) * 24 * 60 * 60 * 1000);
    const maxPerSeed = clampNumber(
        input.maxPerSeed ?? Math.max(1, Math.ceil(input.maxCandidates / SEED_SOURCES.length)),
        1,
        input.maxCandidates
    );
    const youtubeSeedConcurrency = clampNumber(
        input.youtubeSeedConcurrency ?? DEFAULT_YOUTUBE_SEED_CONCURRENCY,
        MIN_YOUTUBE_SEED_CONCURRENCY,
        MAX_YOUTUBE_SEED_CONCURRENCY
    );

    logger.info("Missing RU ingestion started", {
        requestId: input.requestId,
        daysBack: input.daysBack,
        homeMarket,
        compareMarkets,
        maxCandidates: input.maxCandidates,
        maxPerSeed,
        youtubeSeedConcurrency,
        dryRun: input.dryRun,
    });

    const [dbRecentResult, discoveryFeedResult, youtubeSeedResult, yandexSeedResult] = await Promise.all([
        deps.fetchDbRecentCandidates({
            windowStart,
            limit: input.maxCandidates,
            homeMarket,
            compareMarkets,
        }),
        deps.fetchDiscoveryFeedCandidates({
            windowStart,
            limit: input.maxCandidates,
        }),
        deps.fetchYouTubeSeedCandidates({
            limit: input.maxCandidates,
            homeMarket,
            compareMarkets,
            concurrency: youtubeSeedConcurrency,
        }),
        deps.fetchYandexSeedCandidates({
            limit: input.maxCandidates,
            homeMarket,
            compareMarkets,
            concurrency: Math.max(1, Math.floor(youtubeSeedConcurrency / 2)),
        }),
    ]);

    const normalizedDbRecent = normalizeSeedFetchResult({
        seedSource: "db_recent",
        result: dbRecentResult,
    });
    const normalizedDiscoveryFeed = normalizeSeedFetchResult({
        seedSource: "discovery_feed",
        result: discoveryFeedResult,
    });
    const normalizedYoutubeSeed = normalizeSeedFetchResult({
        seedSource: "youtube_seed",
        result: youtubeSeedResult,
    });
    const normalizedYandexSeed = normalizeSeedFetchResult({
        seedSource: "yandex_seed",
        result: yandexSeedResult,
    });

    const providerCallStats = emptyProviderCallCounter();
    const seedProviderCallRows = [
        ...(normalizedDbRecent.providerCalls ?? []),
        ...(normalizedDiscoveryFeed.providerCalls ?? []),
        ...(normalizedYoutubeSeed.providerCalls ?? []),
        ...(normalizedYandexSeed.providerCalls ?? []),
    ];
    for (const row of seedProviderCallRows) {
        providerCallStats[row.provider][row.outcome] += row.count;
    }

    const pooled = buildCandidatePool({
        seedsBySource: {
            db_recent: normalizedDbRecent.candidates,
            discovery_feed: normalizedDiscoveryFeed.candidates,
            youtube_seed: normalizedYoutubeSeed.candidates,
            yandex_seed: normalizedYandexSeed.candidates,
        },
        maxCandidates: input.maxCandidates,
        maxPerSeed,
    });
    let filteredSyntheticCandidates = 0;
    let filteredTestOnlyCandidates = 0;
    const candidates = pooled.candidates.filter((candidate) => {
        const blocked = isCandidateBlockedOutsideTests(candidate);
        if (!blocked.blocked) return true;
        if (blocked.reason === "synthetic_marker") {
            filteredSyntheticCandidates += 1;
        } else if (blocked.reason === "test_only_seed") {
            filteredTestOnlyCandidates += 1;
        }
        return false;
    });
    const candidatesBySeedSource = pooled.candidatesBySeedSource;
    let purgedSyntheticIndexRows = 0;

    if (filteredSyntheticCandidates > 0) {
        logger.warn("Missing RU ingestion filtered synthetic candidates", {
            requestId: input.requestId,
            filteredSyntheticCandidates,
            homeMarket,
            compareMarkets: compareMarketsKey,
        });
    }
    if (filteredTestOnlyCandidates > 0) {
        logger.warn("Missing RU ingestion filtered TEST_ONLY candidates", {
            requestId: input.requestId,
            filteredTestOnlyCandidates,
            homeMarket,
            compareMarkets: compareMarketsKey,
        });
    }

    if (!input.dryRun && process.env.NODE_ENV !== "test" && !process.env.JEST_WORKER_ID) {
        purgedSyntheticIndexRows = await prisma.$executeRaw`
            DELETE FROM "MissingInMarket" m
            USING "ReleaseItem" r
            WHERE m."releaseItemId" = r.id
              AND m."homeMarket" = ${homeMarket}
              AND (
                lower(r.title) ~ '\\m(synthetic|fixture|test)\\M'
                OR lower(r.artist) ~ '\\m(synthetic|fixture|test)\\M'
              )
        `;
        if (purgedSyntheticIndexRows > 0) {
            logger.warn("Missing RU ingestion purged synthetic index rows", {
                requestId: input.requestId,
                homeMarket,
                compareMarkets: compareMarketsKey,
                purgedSyntheticIndexRows,
            });
        }
    }

    for (const seedSource of SEED_SOURCES) {
        logger.metric("ingest_candidates_by_seed_source", candidatesBySeedSource[seedSource], {
            seedSource,
            homeMarket,
            compareMarkets: compareMarketsKey,
        });
    }
    logger.metric("ingest_filtered_synthetic_candidates", filteredSyntheticCandidates, {
        homeMarket,
        compareMarkets: compareMarketsKey,
    });
    logger.metric("ingest_filtered_test_only_candidates", filteredTestOnlyCandidates, {
        homeMarket,
        compareMarkets: compareMarketsKey,
    });
    logger.metric("ingest_purged_synthetic_index_rows", purgedSyntheticIndexRows, {
        homeMarket,
        compareMarkets: compareMarketsKey,
    });

    for (const provider of SUPPORTED_PROVIDERS) {
        for (const outcome of ["live", "cache", "fallback", "negative_cache"] as ProviderCallOutcome[]) {
            const value = providerCallStats[provider][outcome];
            logger.metric("ingest_provider_calls", value, {
                provider,
                outcome,
                homeMarket,
                compareMarkets: compareMarketsKey,
            });
        }
    }

    const candidateKeys = candidates.map((candidate) => ({
        provider: candidate.provider,
        providerId: candidate.providerId,
    }));

    const existingVariants = await deps.fetchExistingVariants({ keys: candidateKeys });
    const existingMap = new Map<string, ExistingVariant>();
    const knownReleaseIds = new Set<string>();
    for (const variant of existingVariants) {
        const key = providerPairKey(variant.provider, variant.providerId);
        if (!existingMap.has(key)) {
            existingMap.set(key, variant);
        }
        knownReleaseIds.add(variant.releaseItemId);
    }

    let variantsUpserted = 0;
    let releasesUpserted = 0;

    const releaseIdsToEvaluate = new Set<string>();

    for (const candidate of candidates) {
        const candidateKey = providerPairKey(candidate.provider, candidate.providerId);
        const existing = existingMap.get(candidateKey);
        const isFresh = Boolean(
            existing
            && Date.now() - safeDate(existing.releaseItemUpdatedAt, existing.updatedAt).getTime() < FRESH_UPDATE_MS
        );

        if (existing?.releaseItemId) {
            releaseIdsToEvaluate.add(existing.releaseItemId);
        }

        if (isFresh || input.dryRun) {
            continue;
        }

        const releaseItemId = await deps.upsertCanonicalRelease({ candidate }).catch(() => "");
        if (!releaseItemId) {
            continue;
        }

        releaseIdsToEvaluate.add(releaseItemId);

        if (!existing) {
            variantsUpserted += 1;
        }

        if (!knownReleaseIds.has(releaseItemId)) {
            knownReleaseIds.add(releaseItemId);
            releasesUpserted += 1;
        }
    }

    const releaseRows = await deps.fetchReleasesByIds({
        releaseItemIds: Array.from(releaseIdsToEvaluate),
    });

    const providerPairsMap = new Map<string, ProviderPair>();
    for (const release of releaseRows) {
        const byProvider = collectProviderIdsByRelease(release);
        for (const [provider, providerIds] of byProvider.entries()) {
            for (const providerId of providerIds) {
                const key = providerPairKey(provider, providerId);
                if (!providerPairsMap.has(key)) {
                    providerPairsMap.set(key, { provider, providerId });
                }
            }
        }
    }

    const providerPairs = Array.from(providerPairsMap.values());
    const processedByProvider = emptyProviderCounter();
    for (const pair of providerPairs) {
        processedByProvider[pair.provider] += 1;
    }

    const markets = [homeMarket, ...compareMarkets];
    const availabilityRows = await deps.fetchAvailabilityRows({
        pairs: providerPairs,
        markets,
    });

    const availabilityMap = new Map<string, AvailabilityRow>();
    for (const row of availabilityRows) {
        const provider = toIngestProvider(row.provider);
        if (!provider) continue;

        availabilityMap.set(
            availabilityKey(provider, row.providerId, row.market),
            row
        );
    }

    const providerStats = emptyProviderStats();

    for (const pair of providerPairs) {
        providerStats[pair.provider].fetchCount += 1;
        for (const market of markets) {
            if (availabilityMap.has(availabilityKey(pair.provider, pair.providerId, market))) {
                providerStats[pair.provider].cacheHit += 1;
            } else {
                providerStats[pair.provider].cacheMiss += 1;
            }
        }
    }

    let missingRowsUpserted = 0;
    let confirmedUpserted = 0;
    let policyUpserted = 0;
    let skippedUnknownCount = 0;
    let filteredSyntheticReleaseRows = 0;
    let policyGuardTriggered = false;
    const policyConfidenceBreakdown = createPolicyConfidenceCounter();
    const policyConfidenceInferredBreakdown = createPolicyConfidenceCounter();
    const policySamples: PolicySampleRow[] = [];
    let policySamplesSeen = 0;
    const indexPolicyMedium = shouldIndexPolicyMedium();

    for (const release of releaseRows) {
        if (
            process.env.NODE_ENV !== "test"
            && (containsSyntheticMarker(release.title) || containsSyntheticMarker(release.artist))
        ) {
            filteredSyntheticReleaseRows += 1;
            if (!input.dryRun) {
                await deps.deleteMissingRow({
                    releaseItemId: release.id,
                    homeMarket,
                });
            }
            continue;
        }

        const byProvider = collectProviderIdsByRelease(release);
        const missingPlatforms: MissingPlatform[] = [];
        const evidenceModes: Array<Exclude<EvidenceMode, "mixed">> = [];
        const evidenceReasons = new Set<string>();
        const evidencePayloads: IngestionEvidencePayload[] = [];
        const policyConfidences: PolicyConfidence[] = [];
        const policyScores: number[] = [];
        let unresolvedUnknownProviderCount = 0;

        let compareAvailabilityHits = 0;

        for (const provider of SUPPORTED_PROVIDERS) {
            const providerIds = byProvider.get(provider) ?? [];
            if (providerIds.length === 0) continue;

            const homeSummary = getAvailabilitySummary({
                provider,
                providerIds,
                market: homeMarket,
                availability: availabilityMap,
            });

            if (homeSummary.status === "UNKNOWN") {
                const policy = await runPolicyInference({
                    deps,
                    release,
                    provider,
                    providerIds,
                    homeMarket,
                    compareMarkets,
                    byProvider,
                    availability: availabilityMap,
                    requestId: input.requestId,
                });

                if (policy.confidence) {
                    policyConfidenceInferredBreakdown[policy.confidence] += 1;
                }

                let shouldIndex = policy.inferred;
                let decisionReason = policy.decisionReason;

                if (shouldIndex && policy.confidence === "MEDIUM" && !indexPolicyMedium) {
                    shouldIndex = false;
                    decisionReason = POLICY_DECISION_REJECT_MEDIUM_DISABLED;
                }

                const projectedPolicyRate = (policyUpserted + 1) / Math.max(1, candidates.length);
                const policyCapReached = policyUpserted >= POLICY_UPSERT_CAP;
                const policyRateAnomalous = candidates.length >= 100
                    && projectedPolicyRate > POLICY_STRICT_MISSING_RATE_ANOMALY_THRESHOLD;
                if (shouldIndex && (policyCapReached || policyRateAnomalous)) {
                    shouldIndex = false;
                    decisionReason = POLICY_DECISION_REJECT_ANOMALY_GUARD;
                    if (!policyGuardTriggered) {
                        policyGuardTriggered = true;
                        logger.warn("Missing RU ingestion policy anomaly guard triggered", {
                            requestId: input.requestId,
                            homeMarket,
                            compareMarkets: compareMarketsKey,
                            policyUpserted,
                            projectedPolicyRate: roundTo3(projectedPolicyRate),
                            threshold: POLICY_STRICT_MISSING_RATE_ANOMALY_THRESHOLD,
                            cap: POLICY_UPSERT_CAP,
                            policyCapReached,
                        });
                        logger.metric("ingest_policy_guard_warning", 1, {
                            homeMarket,
                            compareMarkets: compareMarketsKey,
                            reason: policyCapReached ? "cap" : "strict_rate",
                        });
                    }
                }

                policySamplesSeen = appendSampleWithReservoir(policySamples, {
                    releaseItemId: release.id,
                    provider,
                    homeSearchCount: policy.homeSearchCount,
                    homeBestScore: roundTo3(policy.evidencePayload.bestMatchScore.home),
                    compareSearchCount: policy.compareSearchCount,
                    compareBestScore: policy.evidencePayload.bestMatchScore.compare,
                    otherProviderPresent: policy.otherProviderPresent,
                    indexed: shouldIndex,
                    reason: decisionReason,
                    policyConfidence: policy.confidence,
                }, policySamplesSeen);

                if (!shouldIndex) {
                    unresolvedUnknownProviderCount += 1;
                    continue;
                }

                missingPlatforms.push(PROVIDER_TO_PLATFORM[provider]);
                evidenceModes.push("policy");
                if (policy.confidence) {
                    policyConfidences.push(policy.confidence);
                }
                policyScores.push(policy.policyScore);
                compareAvailabilityHits += policy.compareAvailabilityHits;
                for (const reasonCode of policy.reasonCodes) {
                    evidenceReasons.add(reasonCode);
                }
                evidencePayloads.push(policy.evidencePayload);
                continue;
            }

            const compareSummaries = compareMarkets.map((market) => ({
                market,
                ...getAvailabilitySummary({
                    provider,
                    providerIds,
                    market,
                    availability: availabilityMap,
                }),
            }));

            const compareAvailable = compareSummaries.some((summary) => summary.status === "AVAILABLE");
            if (compareAvailable) {
                compareAvailabilityHits += compareSummaries.filter((summary) => summary.status === "AVAILABLE").length;
            }

            if (homeSummary.status === "UNAVAILABLE" && compareAvailable) {
                missingPlatforms.push(PROVIDER_TO_PLATFORM[provider]);
                evidenceModes.push("confirmed");
                addReasonEnumsFromAvailability(evidenceReasons, homeSummary.reasons);
                addReasonEnumsFromAvailability(
                    evidenceReasons,
                    compareSummaries.flatMap((summary) => summary.reasons)
                );
                evidencePayloads.push({
                    queries: [],
                    marketsChecked: [homeMarket, ...compareMarkets],
                    searchCount: {
                        home: 0,
                        compare: Object.fromEntries(compareMarkets.map((market) => [market, 0])),
                    },
                    policyConfidence: null,
                    bestMatchScore: {
                        home: 1,
                        compare: Object.fromEntries(
                            compareMarkets.map((market) => {
                                const summary = compareSummaries.find((item) => item.market === market);
                                return [market, summary?.status === "AVAILABLE" ? 1 : 0];
                            })
                        ),
                    },
                    matchedIds: {
                        home: providerIds,
                        compare: Object.fromEntries(compareMarkets.map((market) => [market, providerIds])),
                    },
                });
            }
        }

        if (unresolvedUnknownProviderCount > 0) {
            skippedUnknownCount += unresolvedUnknownProviderCount;
        }

        if (missingPlatforms.length === 0) {
            if (unresolvedUnknownProviderCount > 0) {
                continue;
            }
            if (!input.dryRun) {
                await deps.deleteMissingRow({
                    releaseItemId: release.id,
                    homeMarket,
                });
            }
            continue;
        }

        if (input.dryRun) {
            continue;
        }

        const resolvedEvidenceMode = combineEvidence(evidenceModes) === "policy" ? "policy" : "confirmed";
        const resolvedPolicyConfidence = resolvedEvidenceMode === "policy" && policyConfidences.length > 0
            ? (policyConfidences.includes("HIGH") ? "HIGH" : "MEDIUM")
            : null;
        const resolvedPolicyScore = resolvedEvidenceMode === "policy" && policyScores.length > 0
            ? roundTo3(Math.max(...policyScores))
            : null;

        await deps.upsertMissingRow({
            releaseItemId: release.id,
            homeMarket,
            compareMarketsKey,
            missingPlatforms,
            evidenceMode: resolvedEvidenceMode,
            evidenceReason: evidenceReasons.size > 0 ? Array.from(evidenceReasons).join(";") : null,
            policyConfidence: resolvedPolicyConfidence,
            policyScore: resolvedPolicyScore,
            evidencePayload: evidencePayloads.length > 0
                ? {
                    queries: Array.from(new Set(evidencePayloads.flatMap((payload) => payload.queries))),
                    marketsChecked: Array.from(new Set(evidencePayloads.flatMap((payload) => payload.marketsChecked))),
                    searchCount: {
                        home: evidencePayloads.reduce((sum, payload) => sum + (payload.searchCount?.home ?? 0), 0),
                        compare: Object.fromEntries(
                            compareMarkets.map((market) => [
                                market,
                                evidencePayloads.reduce(
                                    (sum, payload) => sum + (payload.searchCount?.compare?.[market] ?? 0),
                                    0
                                ),
                            ])
                        ),
                    },
                    policyConfidence: resolvedPolicyConfidence,
                    bestMatchScore: {
                        home: roundTo3(Math.max(...evidencePayloads.map((payload) => payload.bestMatchScore.home))),
                        compare: Object.fromEntries(
                            compareMarkets.map((market) => [
                                market,
                                roundTo3(Math.max(
                                    ...evidencePayloads.map((payload) => payload.bestMatchScore.compare[market] ?? 0)
                                )),
                            ])
                        ),
                        otherProvider: (() => {
                            const entries = evidencePayloads
                                .flatMap((payload) => Object.entries(payload.bestMatchScore.otherProvider ?? {}));
                            if (entries.length === 0) return undefined;
                            const grouped = new Map<string, number>();
                            for (const [provider, score] of entries) {
                                grouped.set(provider, Math.max(grouped.get(provider) ?? 0, score));
                            }
                            return Object.fromEntries(
                                Array.from(grouped.entries()).map(([provider, score]) => [provider, roundTo3(score)])
                            );
                        })(),
                    },
                    matchedIds: {
                        home: Array.from(new Set(evidencePayloads.flatMap((payload) => payload.matchedIds.home))),
                        compare: Object.fromEntries(
                            compareMarkets.map((market) => [
                                market,
                                Array.from(new Set(evidencePayloads.flatMap((payload) => payload.matchedIds.compare[market] ?? []))),
                            ])
                        ),
                        otherProvider: (() => {
                            const merged = new Map<string, Set<string>>();
                            for (const payload of evidencePayloads) {
                                for (const [provider, ids] of Object.entries(payload.matchedIds.otherProvider ?? {})) {
                                    const bucket = merged.get(provider) ?? new Set<string>();
                                    ids.forEach((id) => bucket.add(id));
                                    merged.set(provider, bucket);
                                }
                            }
                            if (merged.size === 0) return undefined;
                            return Object.fromEntries(
                                Array.from(merged.entries()).map(([provider, ids]) => [provider, Array.from(ids)])
                            );
                        })(),
                    },
                }
                : null,
            score: computeScore({
                missingPlatforms,
                compareMarkets,
                compareAvailabilityHits,
            }),
            source: "ingest",
            computedAt: new Date(),
        });

        missingRowsUpserted += 1;
        if (resolvedEvidenceMode === "confirmed") {
            confirmedUpserted += 1;
        } else {
            policyUpserted += 1;
            if (resolvedPolicyConfidence) {
                policyConfidenceBreakdown[resolvedPolicyConfidence] += 1;
            }
        }
    }

    for (const sample of policySamples) {
        logger.info("Missing RU ingestion policy sample", {
            requestId: input.requestId,
            homeMarket,
            compareMarkets: compareMarketsKey,
            ...sample,
        });
    }

    const durationMs = Date.now() - startedAt;
    const strictMissingRate = candidates.length > 0
        ? Math.round((missingRowsUpserted / candidates.length) * 1000) / 1000
        : 0;
    const policyStrictMissingRate = candidates.length > 0
        ? Math.round((policyUpserted / candidates.length) * 1000) / 1000
        : 0;
    const skippedUnknownRate = candidates.length > 0
        ? Math.round((skippedUnknownCount / candidates.length) * 1000) / 1000
        : 0;

    logger.metric("ingest_run_count", 1, {
        homeMarket,
        compareMarkets: compareMarketsKey,
        dryRun: input.dryRun ? 1 : 0,
    });
    logger.metric("ingest_candidates_fetched", candidates.length, {
        homeMarket,
        compareMarkets: compareMarketsKey,
    });
    logger.metric("ingest_missing_rows_upserted", missingRowsUpserted, {
        homeMarket,
        compareMarkets: compareMarketsKey,
        dryRun: input.dryRun ? 1 : 0,
    });
    logger.metric("ingest_confirmed_rows_upserted", confirmedUpserted, {
        homeMarket,
        compareMarkets: compareMarketsKey,
        dryRun: input.dryRun ? 1 : 0,
    });
    logger.metric("ingest_policy_rows_upserted", policyUpserted, {
        homeMarket,
        compareMarkets: compareMarketsKey,
        dryRun: input.dryRun ? 1 : 0,
    });
    logger.metric("ingest_duration_ms", durationMs, {
        homeMarket,
        compareMarkets: compareMarketsKey,
    });
    logger.metric("ingest_missing_index_duration_ms", durationMs, {
        homeMarket,
        compareMarkets: compareMarketsKey,
    });
    logger.metric("ingest_skipped_unknown", skippedUnknownCount, {
        homeMarket,
        compareMarkets: compareMarketsKey,
    });
    logger.metric("ingest_strict_missing_rate", strictMissingRate, {
        homeMarket,
        compareMarkets: compareMarketsKey,
    });
    logger.metric("policy_strict_missing_rate", policyStrictMissingRate, {
        homeMarket,
        compareMarkets: compareMarketsKey,
    });
    logger.metric("ingest_skipped_unknown_rate", skippedUnknownRate, {
        homeMarket,
        compareMarkets: compareMarketsKey,
    });
    logger.metric("ingest_filtered_synthetic_release_rows", filteredSyntheticReleaseRows, {
        homeMarket,
        compareMarkets: compareMarketsKey,
    });
    logger.metric("ingest_policy_guard_triggered", policyGuardTriggered ? 1 : 0, {
        homeMarket,
        compareMarkets: compareMarketsKey,
    });

    for (const provider of SUPPORTED_PROVIDERS) {
        logger.metric("ingest_provider_fetch_count", providerStats[provider].fetchCount, {
            provider,
            homeMarket,
            compareMarkets: compareMarketsKey,
        });
        logger.metric("ingest_provider_cache_hit", providerStats[provider].cacheHit, {
            provider,
            homeMarket,
            compareMarkets: compareMarketsKey,
        });
        logger.metric("ingest_provider_cache_miss", providerStats[provider].cacheMiss, {
            provider,
            homeMarket,
            compareMarkets: compareMarketsKey,
        });
    }

    const result: MissingRuIngestionResult = {
        dryRun: input.dryRun,
        homeMarket,
        compareMarkets,
        maxPerSeed,
        candidatesFetched: candidates.length,
        candidatesBySeedSource,
        processedByProvider,
        variantsUpserted,
        releasesUpserted,
        missingRowsUpserted,
        confirmedUpserted,
        policyUpserted,
        policyStrictMissingRate,
        purgedSyntheticIndexRows,
        skippedUnknownCount,
        strictMissingRate,
        policyConfidenceBreakdown,
        policyConfidenceInferredBreakdown,
        skippedUnknownRate,
        filteredSyntheticCandidates,
        filteredTestOnlyCandidates,
        policyGuardTriggered,
        durationMs,
        providerStats,
        providerCallStats,
    };

    logger.info("Missing RU ingestion summary", {
        requestId: input.requestId,
        candidatesFetched: result.candidatesFetched,
        missingRowsUpserted: result.missingRowsUpserted,
        strictMissingRate: result.strictMissingRate,
        policyStrictMissingRate: result.policyStrictMissingRate,
        policyConfidenceBreakdown: result.policyConfidenceBreakdown,
    });
    logger.info("Missing RU ingestion completed", {
        requestId: input.requestId,
        ...result,
    });

    return result;
}
