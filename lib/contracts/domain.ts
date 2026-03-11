export type MarketCode = string;

export const AVAILABILITY_STATUSES = ["AVAILABLE", "UNAVAILABLE", "UNKNOWN"] as const;
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];

export type CatalogProvider = "spotify" | "apple_music" | "youtube" | "yandex";
export type DiscoverySource = "charts" | "new" | "for_you";
export type ReleaseType = "track" | "album" | "artist";

export type StreamDonorProvider = "youtube" | "vk" | "telegram" | "soundcloud";

export type StreamType =
    | "direct_audio"
    | "youtube_extract"
    | "vk_extract"
    | "telegram_extract"
    | "soundcloud_extract";

export interface ReleaseSourceVariant {
    provider?: CatalogProvider;
    providerId?: string;
    externalUrl?: string;
    market?: MarketCode;
    durationMs?: number;
    releaseYear?: number;
    isrc?: string;
    upc?: string;
    isPlayable?: boolean;
    streamType?: StreamType;
    streamUrl?: string;
    streamExpiresAt?: string;

    // Compatibility fields used by legacy UI/pipeline.
    sourceProvider?: CatalogProvider;
    sourceId?: string;
    url?: string;
    embedUrl?: string | null;
    previewUrl?: string | null;
    previewKind?: "EMBED_IFRAME" | "DIRECT_URL" | "NONE";
    title?: string;
    artist?: string;
    coverUrl?: string | null;
    isAvailable?: boolean;
    releaseType?: ReleaseType;
}

export interface ReleaseItem {
    id: string;
    canonicalTitle: string;
    canonicalArtist: string;
    coverUrl?: string | null;
    releaseDate?: string;
    availabilitySummary?: {
        homeMarket: MarketCode;
        homeStatus: AvailabilityStatus;
        availableIn: MarketCode[];
        unavailableIn: MarketCode[];
    };
    bestPlayableVariant?: {
        provider: CatalogProvider;
        providerId: string;
        streamType: StreamType;
        durationMs?: number;
    };
    variants: ReleaseSourceVariant[];
    releaseType?: ReleaseType | "mixed";
}

export interface AvailabilityCheckResult {
    status: AvailabilityStatus;
    checkedAt: string;
    source: "cache" | "network" | "worker";
    reason?: string;
}

export interface AvailabilityMatrixEntry {
    provider: CatalogProvider;
    providerId: string;
    market: MarketCode;
    status: AvailabilityStatus;
    checkedAt: string;
}

export interface ResolvedStream {
    streamUrl: string;
    streamType: StreamType;
    expiresAt: string;
    durationMs?: number;
    provider: StreamDonorProvider | CatalogProvider;
    headers?: Record<string, string>;
}
