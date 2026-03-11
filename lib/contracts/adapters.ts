import {
    AvailabilityCheckResult,
    MarketCode,
    ReleaseSourceVariant,
    ResolvedStream,
    StreamDonorProvider,
} from "@/lib/contracts/domain";

export interface ProviderSearchContext {
    homeMarket?: MarketCode;
    compareMarkets?: MarketCode[];
}

export interface ProviderAdapter {
    provider: "spotify" | "apple_music" | "youtube" | "yandex";
    search(
        query: string,
        types: Array<"track" | "album" | "artist">,
        market?: MarketCode,
        limit?: number,
        context?: ProviderSearchContext
    ): Promise<ReleaseSourceVariant[]>;
    checkAvailability(providerId: string, market?: MarketCode): Promise<AvailabilityCheckResult>;
}

export interface StreamDonor {
    donor: StreamDonorProvider;
    resolve(input: {
        releaseItemId: string;
        title: string;
        artist: string;
        preferredProviders?: StreamDonorProvider[];
    }): Promise<ResolvedStream | null>;
}
