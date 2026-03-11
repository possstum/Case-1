import { resolveCatalogSources } from "@/lib/adapters/catalog";
import { getEnabledCatalogProviders } from "@/lib/config/runtimeEnv";
import {
    SearchEntityType,
    SearchProviderDataSource,
    SearchProviderDiagnostics,
    SearchResponse,
    SearchTableItem,
    SearchTableProviderCell,
} from "@/lib/contracts/api";
import { CatalogProvider, ReleaseItem } from "@/lib/contracts/domain";
import {
    MissingPlatform,
    MissingRuRelease,
    getMissingRuReleases,
    normalizeMissingRuQuery,
} from "@/lib/services/missingRuService";

export interface MissingOnlySearchInput {
    requestId: string;
    q: string;
    entityType: SearchEntityType;
    sources: string;
    homeMarket: string;
    compareMarkets: string[];
    missingOnly: boolean;
    includePolicy: boolean;
    includePolicyMedium: boolean;
    limit: number;
    offset: number;
}

function mapProviderToMissingPlatform(provider: CatalogProvider): MissingPlatform {
    switch (provider) {
        case "spotify":
            return "spotify";
        case "youtube":
            return "youtube_music";
        case "apple_music":
            return "apple_music";
        case "yandex":
            return "yandex_music";
    }
}

function mapMissingPlatformToProvider(platform: MissingPlatform): CatalogProvider {
    switch (platform) {
        case "spotify":
            return "spotify";
        case "youtube_music":
            return "youtube";
        case "apple_music":
            return "apple_music";
        case "yandex_music":
            return "yandex";
    }
}

function resolveResultEntityType(entityType: SearchEntityType): "track" | "album" {
    return entityType === "album" ? "album" : "track";
}

function parseReleaseYear(dateValue: string): number | undefined {
    const parsed = Number(dateValue.slice(0, 4));
    return Number.isInteger(parsed) ? parsed : undefined;
}

function buildVariantProviderId(releaseId: string, provider: CatalogProvider): string {
    return `${provider}:${releaseId}`;
}

function buildReleaseItem(
    release: MissingRuRelease,
    entityType: "track" | "album",
    homeMarket: string,
    compareMarkets: string[]
): ReleaseItem {
    const variants = (Object.keys(release.platforms) as MissingPlatform[])
        .filter((platform) => release.platforms[platform].available)
        .map((platform) => {
            const provider = mapMissingPlatformToProvider(platform);
            const providerId = buildVariantProviderId(release.id, provider);
            const snapshot = release.platforms[platform];

            return {
                provider,
                providerId,
                sourceProvider: provider,
                sourceId: providerId,
                title: release.title,
                artist: release.artist,
                coverUrl: release.cover,
                isAvailable: snapshot.available_in_ru,
                releaseType: entityType,
            };
        });

    return {
        id: release.id,
        canonicalTitle: release.title,
        canonicalArtist: release.artist,
        coverUrl: release.cover,
        releaseDate: release.release_date,
        availabilitySummary: {
            homeMarket,
            homeStatus: "UNAVAILABLE",
            availableIn: compareMarkets,
            unavailableIn: [homeMarket],
        },
        variants,
        releaseType: entityType,
    };
}

function buildProviderCell(
    release: MissingRuRelease,
    provider: CatalogProvider,
    source: SearchProviderDataSource
): SearchTableProviderCell {
    const platform = mapProviderToMissingPlatform(provider);
    const snapshot = release.platforms[platform];

    if (release.missing_platforms.includes(platform)) {
        return {
            status: "MISSING",
            source,
        };
    }

    if (snapshot.available && snapshot.available_in_ru) {
        return {
            status: "AVAILABLE",
            providerId: buildVariantProviderId(release.id, provider),
            canPlay: false,
            source,
        };
    }

    return {
        status: "UNKNOWN",
        source,
    };
}

function buildTableItem(
    release: MissingRuRelease,
    providers: CatalogProvider[],
    entityType: "track" | "album",
    source: SearchProviderDataSource
): SearchTableItem {
    const releaseYear = parseReleaseYear(release.release_date);
    const evidenceReason = release.missing_platforms
        .map((platform) => release.platforms[platform].evidenceReason)
        .find((reason): reason is string => Boolean(reason))
        ?? null;
    const mappedProviders = providers.reduce((acc, provider) => {
        acc[provider] = buildProviderCell(release, provider, source);
        return acc;
    }, {} as SearchTableItem["providers"]);

    return {
        canonicalId: release.id,
        releaseItemId: release.id,
        entityType,
        displayLine: `${release.artist} — ${release.title}`,
        meta: {
            releaseDate: release.release_date,
            releaseYear,
            evidenceMode: release.evidenceSummary,
            evidenceReason,
        },
        providers: mappedProviders,
    };
}

export async function performMissingOnlySearch(input: MissingOnlySearchInput): Promise<SearchResponse> {
    const enabledProviders = getEnabledCatalogProviders();
    const providers = resolveCatalogSources(input.sources, { enabledProviders });
    const effectiveProviders: CatalogProvider[] = providers.length > 0
        ? providers
        : enabledProviders;

    const trimmedQuery = input.q.trim();
    const rawQuery: Record<string, string> = {
        homeMarket: input.homeMarket,
        compareMarkets: input.compareMarkets.join(","),
        includePolicy: String(input.includePolicy),
        includePolicyMedium: String(input.includePolicyMedium),
        limit: String(input.limit),
        offset: String(input.offset),
    };

    if (trimmedQuery) {
        rawQuery.artist = trimmedQuery;
    }

    const missingQuery = normalizeMissingRuQuery(rawQuery);
    const missingResponse = await getMissingRuReleases(missingQuery, { requestId: input.requestId });
    const responseSource: SearchProviderDataSource = missingResponse.source ?? "live";

    // Safeguard on search side to keep strict_missing contract deterministic.
    const strictItems = missingResponse.items.filter((item) => item.missing_platforms.length > 0);
    const resultEntityType = resolveResultEntityType(input.entityType);
    const results = strictItems.map((item) =>
        buildReleaseItem(item, resultEntityType, input.homeMarket, input.compareMarkets)
    );
    const tableItems = strictItems.map((item) =>
        buildTableItem(item, effectiveProviders, resultEntityType, responseSource)
    );
    const evidenceTotalsByProvider = effectiveProviders.reduce((acc, provider) => {
        const platform = mapProviderToMissingPlatform(provider);
        const confirmed = strictItems.reduce((count, release) => {
            const snapshot = release.platforms[platform];
            return release.missing_platforms.includes(platform) && snapshot.evidence === "confirmed" ? count + 1 : count;
        }, 0);
        const policy = strictItems.reduce((count, release) => {
            const snapshot = release.platforms[platform];
            return release.missing_platforms.includes(platform) && snapshot.evidence === "policy" ? count + 1 : count;
        }, 0);

        acc[provider] = {
            confirmed,
            policy,
            all: confirmed + policy,
        };
        return acc;
    }, {} as Partial<Record<CatalogProvider, { confirmed: number; policy: number; all: number }>>);
    const providerDiagnostics = effectiveProviders.reduce((acc, provider) => {
        const platform = mapProviderToMissingPlatform(provider);
        const resultCountRaw = strictItems.reduce((count, release) => {
            return release.platforms[platform].available ? count + 1 : count;
        }, 0);

        const diagnostics: SearchProviderDiagnostics = {
            enabled: true,
            used: true,
            dataSource: responseSource,
            resultCountRaw,
            evidenceBreakdown: evidenceTotalsByProvider[provider] ?? { confirmed: 0, policy: 0, all: 0 },
        };
        acc[provider] = diagnostics;
        return acc;
    }, {} as Partial<Record<CatalogProvider, SearchProviderDiagnostics>>);

    return {
        success: true,
        requestId: input.requestId,
        query: {
            q: trimmedQuery,
            entityType: input.entityType,
            homeMarket: input.homeMarket,
            compareMarkets: input.compareMarkets,
            missingOnly: true,
            includePolicy: input.includePolicy,
            limit: input.limit,
            offset: input.offset,
        },
        results,
        categorizedResults: {
            tracks: results.filter((item) => item.releaseType === "track"),
            albums: results.filter((item) => item.releaseType === "album"),
        },
        pagination: {
            offset: input.offset,
            limit: input.limit,
            returned: results.length,
            hasMore: missingResponse.has_more,
            nextOffset: missingResponse.has_more ? input.offset + input.limit : undefined,
            total: missingResponse.total,
        },
        table: {
            providers: effectiveProviders,
            items: tableItems,
        },
        meta: {
            total: missingResponse.total,
            strictMissing: true,
            mode: missingResponse.mode,
            evidenceMode: missingResponse.evidenceMode,
            source: missingResponse.source ?? "live",
            indexItemsCount: responseSource === "index" ? strictItems.length : undefined,
            providerDiagnostics,
        },
    };
}
