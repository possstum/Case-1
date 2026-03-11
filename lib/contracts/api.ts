import {
    AvailabilityMatrixEntry,
    CatalogProvider,
    MarketCode,
    ReleaseItem,
    ResolvedStream,
    StreamDonorProvider,
} from "@/lib/contracts/domain";

export type SearchEntityType = "track" | "album" | "all";
export type ProviderPresenceStatus = "AVAILABLE" | "MISSING" | "UNKNOWN" | "CHECKING";
export type SearchProviderDataSource = "live" | "cache" | "db_fallback" | "index";

export interface SearchTableProviderCell {
    status: ProviderPresenceStatus;
    providerId?: string;
    url?: string;
    canPlay?: boolean;
    source?: SearchProviderDataSource;
    degradedReason?: string;
}

export interface SearchTableItem {
    canonicalId: string;
    releaseItemId: string;
    entityType: "track" | "album";
    displayLine: string;
    meta: {
        durationMs?: number;
        releaseDate?: string;
        releaseYear?: number;
        evidenceMode?: "confirmed" | "policy" | "mixed";
        evidenceReason?: string | null;
    };
    providers: Partial<Record<CatalogProvider, SearchTableProviderCell>>;
}

export interface SearchRequestQuery {
    q: string;
    entityType: SearchEntityType;
    types: string;
    sources: string;
    homeMarket: MarketCode;
    compareMarkets: MarketCode[];
    missingOnly: boolean;
    includePolicy?: boolean;
    includePolicyMedium?: boolean;
    limit: number;
    offset: number;
    maxPerSource?: number;
}

export interface SearchProviderDiagnostics {
    enabled: boolean;
    used: boolean;
    dataSource: SearchProviderDataSource;
    degradedReason?: string;
    latencyMs?: number;
    resultCountRaw?: number;
    evidenceBreakdown?: {
        confirmed: number;
        policy: number;
        all: number;
    };
}

export interface SearchResponse {
    success: boolean;
    requestId: string;
    query: Pick<SearchRequestQuery, "q" | "entityType" | "homeMarket" | "compareMarkets" | "missingOnly" | "includePolicy" | "limit" | "offset">;
    results: ReleaseItem[];
    categorizedResults?: {
        tracks: ReleaseItem[];
        albums: ReleaseItem[];
    };
    pagination?: {
        offset: number;
        limit: number;
        returned: number;
        hasMore: boolean;
        nextOffset?: number;
        total?: number;
    };
    meta?: {
        total?: number;
        strictMissing?: boolean;
        mode?: "default" | "search";
        evidenceMode?: "confirmed" | "policy" | "mixed";
        source?: "index" | "live";
        indexItemsCount?: number;
        providerDiagnostics?: Partial<Record<CatalogProvider, SearchProviderDiagnostics>>;
    };
    table: {
        providers: CatalogProvider[];
        items: SearchTableItem[];
    };
}

export interface AvailabilityMatrixResponse {
    success: boolean;
    releaseItemId: string;
    matrix: AvailabilityMatrixEntry[];
}

export interface StreamResolveRequest {
    releaseItemId: string;
    preferredProviders?: StreamDonorProvider[];
    clientCapabilities?: {
        supportsHls?: boolean;
        supportsWebm?: boolean;
    };
}

export interface StreamResolveResponse {
    success: boolean;
    requestId: string;
    streamUrl: ResolvedStream["streamUrl"];
    streamType: ResolvedStream["streamType"];
    expiresAt: ResolvedStream["expiresAt"];
    durationMs?: number;
    provider: ResolvedStream["provider"];
    headers?: Record<string, string>;
}

export interface DiscoveryMissingResponse {
    success: boolean;
    requestId: string;
    cursor?: string;
    results: Array<{
        releaseItemId: string;
        homeMarket: MarketCode;
        score: number;
    }>;
}

export interface DiscoveryResultsResponse {
    success: boolean;
    requestId: string;
    cursor?: string;
    results: ReleaseItem[];
}

export interface MissingRuReleaseResponse {
    success: boolean;
    requestId: string;
    mode: "default" | "search";
    evidenceMode: "confirmed" | "policy" | "mixed";
    source?: "index" | "live";
    items: Array<{
        id: string;
        artist: string;
        title: string;
        release_date: string;
        cover: string | null;
        genres: string[];
        platforms: {
            spotify: {
                available: boolean;
                available_in_ru: boolean;
                available_in_compare: boolean;
                score: number;
                isTop: boolean;
                isNew: boolean;
                evidence: "confirmed" | "policy" | "unknown";
                evidenceReason: string | null;
            };
            youtube_music: {
                available: boolean;
                available_in_ru: boolean;
                available_in_compare: boolean;
                score: number;
                isTop: boolean;
                isNew: boolean;
                evidence: "confirmed" | "policy" | "unknown";
                evidenceReason: string | null;
            };
            apple_music: {
                available: boolean;
                available_in_ru: boolean;
                available_in_compare: boolean;
                score: number;
                isTop: boolean;
                isNew: boolean;
                evidence: "confirmed" | "policy" | "unknown";
                evidenceReason: string | null;
            };
            yandex_music: {
                available: boolean;
                available_in_ru: boolean;
                available_in_compare: boolean;
                score: number;
                isTop: boolean;
                isNew: boolean;
                evidence: "confirmed" | "policy" | "unknown";
                evidenceReason: string | null;
            };
        };
        missing_platforms: Array<"spotify" | "youtube_music" | "apple_music" | "yandex_music">;
        total_score: number;
        is_top: boolean;
        is_new: boolean;
        evidenceSummary: "confirmed" | "policy" | "mixed";
        policyConfidence?: "HIGH" | "MEDIUM" | null;
        explain: {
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
        };
    }>;
    meta: {
        total: number;
        offset: number;
        limit: number;
        totalConfirmed: number;
        totalPolicy: number;
        totalAll: number;
        policyConfidenceBreakdown: {
            HIGH: number;
            MEDIUM: number;
        };
    };
    releases: Array<{
        id: string;
        artist: string;
        title: string;
        release_date: string;
        cover: string | null;
        genres: string[];
        platforms: {
            spotify: {
                available: boolean;
                available_in_ru: boolean;
                available_in_compare: boolean;
                score: number;
                isTop: boolean;
                isNew: boolean;
                evidence: "confirmed" | "policy" | "unknown";
                evidenceReason: string | null;
            };
            youtube_music: {
                available: boolean;
                available_in_ru: boolean;
                available_in_compare: boolean;
                score: number;
                isTop: boolean;
                isNew: boolean;
                evidence: "confirmed" | "policy" | "unknown";
                evidenceReason: string | null;
            };
            apple_music: {
                available: boolean;
                available_in_ru: boolean;
                available_in_compare: boolean;
                score: number;
                isTop: boolean;
                isNew: boolean;
                evidence: "confirmed" | "policy" | "unknown";
                evidenceReason: string | null;
            };
            yandex_music: {
                available: boolean;
                available_in_ru: boolean;
                available_in_compare: boolean;
                score: number;
                isTop: boolean;
                isNew: boolean;
                evidence: "confirmed" | "policy" | "unknown";
                evidenceReason: string | null;
            };
        };
        missing_platforms: Array<"spotify" | "youtube_music" | "apple_music" | "yandex_music">;
        total_score: number;
        is_top: boolean;
        is_new: boolean;
        evidenceSummary: "confirmed" | "policy" | "mixed";
        policyConfidence?: "HIGH" | "MEDIUM" | null;
        explain: {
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
        };
    }>;
    total: number;
    limit: number;
    offset: number;
    has_more: boolean;
}
