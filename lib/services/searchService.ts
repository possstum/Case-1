import { resolveCatalogSources } from "@/lib/adapters/catalog";
import {
    SearchEntityType,
    SearchProviderDataSource,
    SearchProviderDiagnostics,
    SearchResponse,
    SearchTableItem,
    SearchTableProviderCell,
} from "@/lib/contracts/api";
import { AvailabilityStatus, CatalogProvider, MarketCode, ReleaseItem } from "@/lib/contracts/domain";
import { deduplicateVariants } from "@/lib/pipeline/dedupe";
import { redis } from "@/lib/redis";
import { logMergeDecisions, upsertReleaseItem } from "@/lib/releaseStore";
import { checkAvailabilityForVariant, summarizeAvailability } from "@/lib/services/availabilityService";
import { enqueueMissingDiff, enqueueStreamResolveWarmup } from "@/lib/services/queueService";
import { normalizedToReleaseVariant } from "@/lib/services/variantMapper";
import { logger } from "@/lib/observability/logger";
import { NormalizedReleaseVariant } from "@/types/integration";
import { getCatalogAdapter } from "@/lib/adapters/catalog";
import { getEnabledCatalogProviders } from "@/lib/config/runtimeEnv";
import { expandQueryVariants, fuzzyScore, normalizeText, TEXT_FUZZY_THRESHOLDS } from "@/lib/search/text";

type SearchEntity = "track" | "album";
type ProviderSearchState = "ok" | "failed" | "skipped";

type ProviderFanOutResult = {
    provider: CatalogProvider;
    state: ProviderSearchState;
    variants: NormalizedReleaseVariant[];
    diagnostics: SearchProviderDiagnostics;
};

const PROVIDER_ENTITY_SUPPORT: Record<CatalogProvider, SearchEntity[]> = {
    spotify: ["track", "album"],
    apple_music: ["track", "album"],
    youtube: ["track"],
    yandex: ["track"],
};

const MIN_PROVIDER_LIMIT = 25;
const DEFAULT_PROVIDER_LIMIT = 80;
const MAX_PROVIDER_LIMIT = 300;
const MAX_QUERY_VARIANTS = 6;
const DEFAULT_QUERY_VARIANT_TIMEOUT_MS = 8_000;
const MIN_QUERY_VARIANT_TIMEOUT_MS = 2_000;
const MAX_QUERY_VARIANT_TIMEOUT_MS = 30_000;
const DEFAULT_QUERY_VARIANT_CONCURRENCY = 2;
const MAX_QUERY_VARIANT_CONCURRENCY = 4;
const MIN_PER_QUERY_PROVIDER_LIMIT = 25;
const SEARCH_CACHE_VERSION = "v5";
const SEARCH_MIN_SCORE_STRICT = TEXT_FUZZY_THRESHOLDS.MIN_SCORE_STRICT;
const SEARCH_MIN_SCORE_FALLBACK = TEXT_FUZZY_THRESHOLDS.MIN_SCORE_FALLBACK;

const DATA_SOURCE_PRIORITY: Record<SearchProviderDataSource, number> = {
    live: 1,
    cache: 2,
    db_fallback: 3,
    index: 4,
};

function parseTypes(types: string): Array<"track" | "album"> {
    const rows = types
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);

    if (rows.length === 0) return ["track", "album"];

    const normalized = rows.filter((v): v is "track" | "album" =>
        v === "track" || v === "album"
    );

    return normalized.length > 0 ? normalized : ["track", "album"];
}

function resolveRequestedTypes(entityType: SearchEntityType, fallbackTypes: string): SearchEntity[] {
    if (entityType === "track") return ["track"];
    if (entityType === "album") return ["album"];
    return parseTypes(fallbackTypes);
}

function isCatalogProvider(value: string | undefined): value is CatalogProvider {
    return value === "spotify" || value === "apple_music" || value === "youtube" || value === "yandex";
}

function resolveVariantProvider(variant: ReleaseItem["variants"][number]): CatalogProvider | null {
    const provider = variant.provider ?? variant.sourceProvider;
    return isCatalogProvider(provider) ? provider : null;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const id = setTimeout(() => reject(new Error(`timeout:${ms}`)), ms);
        promise
            .then((value) => {
                clearTimeout(id);
                resolve(value);
            })
            .catch((error) => {
                clearTimeout(id);
                reject(error);
            });
    });
}

function expandSearchQueries(query: string): string[] {
    return expandQueryVariants(query, {
        includeKeyboardLayout: true,
        maxVariants: MAX_QUERY_VARIANTS,
    });
}

function variantKey(variant: NormalizedReleaseVariant): string {
    const provider = variant.provider ?? variant.sourceProvider;
    const providerId = variant.providerId ?? variant.sourceId;
    return `${provider ?? "unknown"}:${providerId ?? "unknown"}:${variant.releaseType ?? "unknown"}`;
}

function dedupeProviderVariants(variants: NormalizedReleaseVariant[]): NormalizedReleaseVariant[] {
    const unique = new Map<string, NormalizedReleaseVariant>();
    for (const variant of variants) {
        const key = variantKey(variant);
        if (!unique.has(key)) {
            unique.set(key, variant);
        }
    }
    return Array.from(unique.values());
}

function resolveVariantDataSource(variant: NormalizedReleaseVariant): SearchProviderDataSource {
    return variant.searchMeta?.dataSource ?? "live";
}

function pickPreferredDataSource(
    variants: NormalizedReleaseVariant[],
    fallbackSource: SearchProviderDataSource = "live"
): SearchProviderDataSource {
    if (variants.length === 0) return fallbackSource;

    return variants.reduce<SearchProviderDataSource>((current, variant) => {
        const source = resolveVariantDataSource(variant);
        return DATA_SOURCE_PRIORITY[source] > DATA_SOURCE_PRIORITY[current]
            ? source
            : current;
    }, fallbackSource);
}

function firstVariantDegradedReason(variants: NormalizedReleaseVariant[]): string | undefined {
    return variants.find((variant) => Boolean(variant.searchMeta?.degradedReason))
        ?.searchMeta
        ?.degradedReason;
}

function normalizeErrorReason(error: unknown): string {
    if (error instanceof Error && error.message) {
        return error.message;
    }
    return String(error);
}

function clampNumber(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

function readIntEnv(
    key: string,
    fallback: number,
    min: number,
    max: number
): number {
    const raw = process.env[key];
    if (!raw) return fallback;

    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return clampNumber(Math.floor(parsed), min, max);
}

async function mapWithConcurrency<T, R>(
    items: T[],
    concurrency: number,
    fn: (item: T) => Promise<R>
): Promise<R[]> {
    if (items.length === 0) return [];

    const limit = clampNumber(concurrency, 1, items.length);
    const results = new Array<R>(items.length);
    let cursor = 0;

    const worker = async () => {
        while (cursor < items.length) {
            const index = cursor;
            cursor += 1;
            results[index] = await fn(items[index]);
        }
    };

    await Promise.all(Array.from({ length: limit }, () => worker()));
    return results;
}

function inferReleaseType(variants: NormalizedReleaseVariant[]): ReleaseItem["releaseType"] {
    const types = Array.from(new Set(
        variants
            .map((variant) => variant.releaseType)
            .filter((type): type is "track" | "album" | "artist" => Boolean(type))
    ));

    if (types.length === 0) return undefined;
    if (types.length === 1) return types[0];
    return "mixed";
}

function matchesRequestedType(releaseType: ReleaseItem["releaseType"], requestedTypes: SearchEntity[]): boolean {
    if (!releaseType || releaseType === "mixed" || releaseType === "artist") return false;
    return requestedTypes.includes(releaseType);
}

function scoreRelevance(item: {
    canonicalTitle: string;
    canonicalArtist: string;
    variants: Array<{ provider?: CatalogProvider; sourceProvider?: CatalogProvider }>;
}, queryTerms: string[]): number {
    const artist = normalizeText(item.canonicalArtist);
    const title = normalizeText(item.canonicalTitle);
    if (!artist && !title) return 0;

    const artistTokens = artist.split(" ").filter(Boolean);
    const titleTokens = title.split(" ").filter(Boolean);

    let score = 0;
    for (const term of queryTerms) {
        if (!term) continue;

        if (artist === term) score += 120;
        else if (artist.startsWith(`${term} `) || artist.endsWith(` ${term}`)) score += 95;
        else if (artist.includes(term)) score += 80;
        else {
            const artistFuzzy = fuzzyScore(term, artist);
            if (artistFuzzy >= SEARCH_MIN_SCORE_STRICT) score += 68;
            else if (artistFuzzy >= SEARCH_MIN_SCORE_FALLBACK) score += 42;
        }

        if (title === term) score += 60;
        else if (title.startsWith(term)) score += 45;
        else if (title.includes(term)) score += 25;
        else {
            const titleFuzzy = fuzzyScore(term, title);
            if (titleFuzzy >= SEARCH_MIN_SCORE_STRICT) score += 30;
            else if (titleFuzzy >= SEARCH_MIN_SCORE_FALLBACK) score += 18;
        }

        if (artistTokens.some((token) => fuzzyScore(term, token) >= SEARCH_MIN_SCORE_STRICT)) {
            score += 22;
        } else if (titleTokens.some((token) => fuzzyScore(term, token) >= SEARCH_MIN_SCORE_STRICT)) {
            score += 10;
        }
    }

    const providerCoverage = new Set(
        item.variants
            .map((variant) => variant.provider ?? variant.sourceProvider)
            .filter(Boolean)
    ).size;

    return score + providerCoverage * 2;
}

function formatDisplayLine(item: ReleaseItem): string {
    return `${item.canonicalArtist} — ${item.canonicalTitle}`;
}

function pickDurationMs(item: ReleaseItem): number | undefined {
    return item.variants.find((variant) => typeof variant.durationMs === "number")?.durationMs;
}

function pickReleaseYear(item: ReleaseItem): number | undefined {
    return item.variants
        .map((variant) => variant.releaseYear)
        .find((year): year is number => typeof year === "number");
}

function buildTableProviderCell(input: {
    item: ReleaseItem;
    provider: CatalogProvider;
    providerState: ProviderSearchState | undefined;
    providerDiagnostic: SearchProviderDiagnostics | undefined;
}): SearchTableProviderCell {
    const variant = input.item.variants.find((row) => resolveVariantProvider(row) === input.provider);
    const source = input.providerDiagnostic?.dataSource;
    const degradedReason = input.providerDiagnostic?.degradedReason;

    if (variant) {
        return {
            status: "AVAILABLE",
            providerId: variant.providerId ?? variant.sourceId,
            url: variant.externalUrl ?? variant.url,
            canPlay: Boolean(variant.previewUrl || variant.embedUrl || variant.streamUrl),
            source,
            degradedReason,
        };
    }

    if (input.providerState === "failed" || input.providerState === "skipped") {
        return {
            status: "UNKNOWN",
            source,
            degradedReason,
        };
    }

    return {
        status: "MISSING",
        source,
        degradedReason,
    };
}

function buildTableItem(input: {
    item: ReleaseItem;
    providers: CatalogProvider[];
    providerStates: Map<CatalogProvider, ProviderSearchState>;
    providerDiagnostics: Map<CatalogProvider, SearchProviderDiagnostics>;
}): SearchTableItem | null {
    if (!input.item.releaseType || input.item.releaseType === "mixed" || input.item.releaseType === "artist") {
        return null;
    }

    const releaseYear = pickReleaseYear(input.item);

    const providers = input.providers.reduce((acc, provider) => {
        acc[provider] = buildTableProviderCell({
            item: input.item,
            provider,
            providerState: input.providerStates.get(provider),
            providerDiagnostic: input.providerDiagnostics.get(provider),
        });
        return acc;
    }, {} as SearchTableItem["providers"]);

    return {
        canonicalId: input.item.id,
        releaseItemId: input.item.id,
        entityType: input.item.releaseType,
        displayLine: formatDisplayLine(input.item),
        meta: {
            durationMs: pickDurationMs(input.item),
            releaseYear,
            releaseDate: releaseYear ? String(releaseYear) : undefined,
        },
        providers,
    };
}

async function resolveAvailabilityForCluster(input: {
    variants: NormalizedReleaseVariant[];
    homeMarket: MarketCode;
    compareMarkets: MarketCode[];
}) {
    const markets = [input.homeMarket, ...input.compareMarkets];
    const matrix: Array<{
        provider: CatalogProvider;
        providerId: string;
        market: MarketCode;
        status: AvailabilityStatus;
        checkedAt: string;
    }> = [];

    for (const variant of input.variants) {
        const provider = variant.provider ?? variant.sourceProvider;
        const providerId = variant.providerId ?? variant.sourceId;
        if (!provider || !providerId) continue;

        for (const market of markets) {
            const checked = await checkAvailabilityForVariant({ provider, providerId, market });
            matrix.push({
                provider,
                providerId,
                market,
                status: checked.status,
                checkedAt: checked.checkedAt,
            });
        }
    }

    return matrix;
}

export interface SearchServiceInput {
    requestId: string;
    q: string;
    entityType: SearchEntityType;
    types: string;
    sources: string;
    homeMarket: MarketCode;
    compareMarkets: MarketCode[];
    missingOnly: boolean;
    limit: number;
    offset: number;
    maxPerSource?: number;
}

export async function performSearch(input: SearchServiceInput): Promise<SearchResponse> {
    const requestedTypes = resolveRequestedTypes(input.entityType, input.types);
    const queryVariants = expandSearchQueries(input.q);
    const effectiveQueries = queryVariants.length > 0 ? queryVariants : [input.q];
    const normalizedQueryTerms = Array.from(
        new Set(effectiveQueries.map(normalizeText).filter(Boolean))
    );
    const queryVariantTimeoutMs = readIntEnv(
        "SEARCH_PROVIDER_QUERY_TIMEOUT_MS",
        DEFAULT_QUERY_VARIANT_TIMEOUT_MS,
        MIN_QUERY_VARIANT_TIMEOUT_MS,
        MAX_QUERY_VARIANT_TIMEOUT_MS
    );
    const queryVariantConcurrency = readIntEnv(
        "SEARCH_QUERY_VARIANT_CONCURRENCY",
        DEFAULT_QUERY_VARIANT_CONCURRENCY,
        1,
        MAX_QUERY_VARIANT_CONCURRENCY
    );
    const cacheKey = [
        `search:${SEARCH_CACHE_VERSION}`,
        Buffer.from(input.q).toString("hex"),
        input.entityType,
        requestedTypes.join("-"),
        input.types,
        input.sources,
        input.homeMarket,
        input.compareMarkets.join("-"),
        input.missingOnly ? "missing" : "all",
        input.limit,
        input.offset,
        input.maxPerSource ?? "default",
        effectiveQueries.join("|"),
    ].join(":");

    const cached = await redis.get(cacheKey);
    if (cached) {
        return JSON.parse(cached) as SearchResponse;
    }

    const enabledProviders = getEnabledCatalogProviders();
    const providers = resolveCatalogSources(input.sources, { enabledProviders });
    const effectiveProviders: CatalogProvider[] = providers.length > 0
        ? providers
        : enabledProviders;
    const targetCount = input.offset + input.limit;
    const desiredProviderLimit = input.maxPerSource ?? Math.max(DEFAULT_PROVIDER_LIMIT, targetCount);
    const providerLimit = clampNumber(desiredProviderLimit, MIN_PROVIDER_LIMIT, MAX_PROVIDER_LIMIT);

    const fanOut = effectiveProviders.map(async (provider): Promise<ProviderFanOutResult> => {
        const supported = PROVIDER_ENTITY_SUPPORT[provider];
        const shouldSearch = requestedTypes.some((type) => supported.includes(type));
        if (!shouldSearch) {
            return {
                provider,
                state: "skipped" as const,
                variants: [] as NormalizedReleaseVariant[],
                diagnostics: {
                    enabled: true,
                    used: false,
                    dataSource: "live",
                    resultCountRaw: 0,
                    latencyMs: 0,
                },
            };
        }

        const adapter = getCatalogAdapter(provider);
        const perQueryLimit = Math.max(MIN_PER_QUERY_PROVIDER_LIMIT, Math.ceil(providerLimit / effectiveQueries.length));
        const startedAtMs = Date.now();

        try {
            let hadFailures = false;
            let firstFailureReason: string | undefined;
            const variantsByQuery = await mapWithConcurrency(
                effectiveQueries,
                queryVariantConcurrency,
                async (query) => {
                    try {
                        return await withTimeout(
                            adapter.search(
                                query,
                                requestedTypes,
                                input.homeMarket,
                                perQueryLimit,
                                {
                                    homeMarket: input.homeMarket,
                                    compareMarkets: input.compareMarkets,
                                }
                            ),
                            queryVariantTimeoutMs
                        ) as NormalizedReleaseVariant[];
                    } catch (error) {
                        hadFailures = true;
                        if (!firstFailureReason) {
                            firstFailureReason = normalizeErrorReason(error);
                        }
                        logger.warn("Provider query variant failed", {
                            requestId: input.requestId,
                            provider,
                            query,
                            error: normalizeErrorReason(error),
                        });
                        return [] as NormalizedReleaseVariant[];
                    }
                }
            );

            const rawVariants = variantsByQuery.flat();
            const variants = dedupeProviderVariants(rawVariants).slice(0, providerLimit);
            const state: ProviderSearchState = hadFailures && variants.length === 0 ? "failed" : "ok";
            const dataSource = pickPreferredDataSource(rawVariants, "live");
            const degradedReason = firstVariantDegradedReason(rawVariants) ?? firstFailureReason;
            const diagnostics: SearchProviderDiagnostics = {
                enabled: true,
                used: true,
                dataSource,
                degradedReason,
                resultCountRaw: rawVariants.length,
                latencyMs: Date.now() - startedAtMs,
            };
            return {
                provider,
                state,
                variants,
                diagnostics,
            };
        } catch (error) {
            const reason = normalizeErrorReason(error);
            logger.warn("Provider search failed", {
                requestId: input.requestId,
                provider,
                error: reason,
            });
            return {
                provider,
                state: "failed" as const,
                variants: [] as NormalizedReleaseVariant[],
                diagnostics: {
                    enabled: true,
                    used: true,
                    dataSource: "live",
                    degradedReason: reason,
                    resultCountRaw: 0,
                    latencyMs: Date.now() - startedAtMs,
                },
            };
        }
    });

    const settled = await Promise.all(fanOut);
    const providerStates = new Map<CatalogProvider, ProviderSearchState>(
        settled.map((entry) => [entry.provider, entry.state])
    );
    const providerDiagnosticsMap = new Map<CatalogProvider, SearchProviderDiagnostics>(
        settled.map((entry) => [entry.provider, entry.diagnostics])
    );
    const providerDiagnostics = Object.fromEntries(
        settled.map((entry) => [entry.provider, entry.diagnostics])
    ) as Partial<Record<CatalogProvider, SearchProviderDiagnostics>>;
    const allVariants = settled.flatMap((entry) => entry.variants) as NormalizedReleaseVariant[];

    const { items, logs } = deduplicateVariants(allVariants);
    const typedCandidates = items
        .map((item) => ({
            item,
            releaseType: item.releaseType ?? inferReleaseType(item.variants),
        }))
        .filter((entry) => matchesRequestedType(entry.releaseType, requestedTypes))
        .sort((left, right) => {
            const leftScore = scoreRelevance(left.item, normalizedQueryTerms);
            const rightScore = scoreRelevance(right.item, normalizedQueryTerms);
            if (leftScore !== rightScore) return rightScore - leftScore;
            return right.item.variants.length - left.item.variants.length;
        });

    const pagedResults: ReleaseItem[] = [];
    let totalIncluded = 0;

    for (const candidate of typedCandidates) {
        const persistentId = await upsertReleaseItem(candidate.item).catch(() => candidate.item.id);

        const matrix = await resolveAvailabilityForCluster({
            variants: candidate.item.variants,
            homeMarket: input.homeMarket,
            compareMarkets: input.compareMarkets,
        });

        const summary = summarizeAvailability({
            homeMarket: input.homeMarket,
            compareMarkets: input.compareMarkets,
            matrix,
        });

        const normalizedVariants = candidate.item.variants.map(normalizedToReleaseVariant);
        const bestPreviewVariant = normalizedVariants.find((variant) => variant.previewUrl);

        const mappedItem: ReleaseItem = {
            id: persistentId,
            canonicalTitle: candidate.item.canonicalTitle,
            canonicalArtist: candidate.item.canonicalArtist,
            coverUrl: candidate.item.coverUrl,
            releaseType: candidate.releaseType,
            availabilitySummary: {
                homeMarket: input.homeMarket,
                homeStatus: summary.homeStatus,
                availableIn: summary.availableIn,
                unavailableIn: summary.unavailableIn,
            },
            variants: normalizedVariants,
            bestPlayableVariant: bestPreviewVariant?.provider
                ? {
                    provider: bestPreviewVariant.provider,
                    providerId: bestPreviewVariant.providerId ?? "",
                    streamType: "direct_audio",
                    durationMs: bestPreviewVariant.durationMs,
                }
                : undefined,
        };

        const includeInResults = !input.missingOnly
            || (
                mappedItem.availabilitySummary?.homeStatus === "UNAVAILABLE"
                && (mappedItem.availabilitySummary.availableIn.length ?? 0) > 0
            );

        if (includeInResults) {
            if (totalIncluded >= input.offset && pagedResults.length < input.limit) {
                pagedResults.push(mappedItem);
            }
            totalIncluded += 1;
        }

        if (totalIncluded > targetCount && pagedResults.length >= input.limit) {
            break;
        }
    }

    const hasMore = totalIncluded > targetCount;
    const tableItems = pagedResults
        .map((item) => buildTableItem({
            item,
            providers: effectiveProviders,
            providerStates,
            providerDiagnostics: providerDiagnosticsMap,
        }))
        .filter((row): row is SearchTableItem => Boolean(row));

    for (const item of pagedResults) {
        void enqueueMissingDiff({
            releaseItemId: item.id,
            homeMarket: input.homeMarket,
            compareMarkets: input.compareMarkets,
        });

        void enqueueStreamResolveWarmup({
            releaseItemId: item.id,
            preferredProviders: ["youtube", "vk", "telegram", "soundcloud"],
        });
    }

    const response: SearchResponse = {
        success: true,
        requestId: input.requestId,
        query: {
            q: input.q,
            entityType: input.entityType,
            homeMarket: input.homeMarket,
            compareMarkets: input.compareMarkets,
            missingOnly: input.missingOnly,
            limit: input.limit,
            offset: input.offset,
        },
        results: pagedResults,
        categorizedResults: {
            tracks: pagedResults.filter((item) => item.releaseType === "track"),
            albums: pagedResults.filter((item) => item.releaseType === "album"),
        },
        pagination: {
            offset: input.offset,
            limit: input.limit,
            returned: pagedResults.length,
            hasMore,
            nextOffset: hasMore ? input.offset + input.limit : undefined,
        },
        table: {
            providers: effectiveProviders,
            items: tableItems,
        },
        meta: {
            source: "live",
            providerDiagnostics,
        },
    };

    await redis.setex(cacheKey, 600, JSON.stringify(response));

    logMergeDecisions(logs).catch((error) => logger.error("Merge log persist failed", error, { requestId: input.requestId }));

    return response;
}
