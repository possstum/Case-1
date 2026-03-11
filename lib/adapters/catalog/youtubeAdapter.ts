import { ProviderAdapter } from "@/lib/contracts/adapters";
import { searchYouTubeVideos } from "@/lib/integrations/youtube";
import { getYouTubeApiKey } from "@/lib/config/runtimeEnv";
import { NormalizedReleaseVariant } from "@/types/integration";
import { logger } from "@/lib/observability/logger";

function normalize(variant: NormalizedReleaseVariant): NormalizedReleaseVariant {
    return {
        ...variant,
        provider: "youtube",
        providerId: variant.sourceId,
        externalUrl: variant.externalUrl ?? variant.url,
        isPlayable: Boolean(variant.previewUrl || variant.embedUrl),
    };
}

function normalizeRegionCode(value: string | undefined): string | undefined {
    const normalized = (value ?? "").trim().toUpperCase();
    return normalized.length === 2 ? normalized : undefined;
}

function marketToRelevanceLanguage(market: string | undefined): string | undefined {
    if (!market) return undefined;
    if (market === "RU") return "ru";
    if (market === "DE") return "de";
    if (market === "US" || market === "GB") return "en";
    return undefined;
}

export const youtubeAdapter: ProviderAdapter = {
    provider: "youtube",

    async search(query, types, market, limit = 10, context) {
        const requestedTypes = Array.from(
            new Set(
                types.filter((type): type is "track" | "artist" => type === "track" || type === "artist")
            )
        );
        if (requestedTypes.length === 0) return [];
        const regionCode = normalizeRegionCode(market ?? context?.homeMarket);
        const homeMarket = (context?.homeMarket ?? regionCode ?? "").toUpperCase();
        const compareMarkets = context?.compareMarkets ?? [];
        const relevanceLanguage = marketToRelevanceLanguage(regionCode);

        logger.info("YouTube adapter search request", {
            provider: "youtube",
            query,
            types: requestedTypes,
            limit,
            market: regionCode ?? null,
            regionCode: regionCode ?? null,
            relevanceLanguage: relevanceLanguage ?? null,
            homeMarket: homeMarket || null,
            compareMarkets,
        });

        const rows = await searchYouTubeVideos({
            query,
            limit,
            types: requestedTypes,
            homeMarket,
            compareMarkets,
            regionCode,
            relevanceLanguage,
        });

        logger.info("YouTube adapter search response", {
            provider: "youtube",
            query,
            types: requestedTypes,
            limit,
            market: regionCode ?? null,
            regionCode: regionCode ?? null,
            relevanceLanguage: relevanceLanguage ?? null,
            homeMarket: homeMarket || null,
            compareMarkets,
            resultCount: rows.length,
        });

        return rows.map(normalize);
    },

    async checkAvailability(providerId, market) {
        const apiKey = getYouTubeApiKey();
        const normalizedMarket = (market ?? "").toUpperCase();

        if (!apiKey || !normalizedMarket || normalizedMarket.length !== 2) {
            return {
                status: "UNKNOWN",
                checkedAt: new Date().toISOString(),
                source: "network",
                reason: "YOUTUBE_MARKET_AVAILABILITY_UNKNOWN",
            };
        }

        try {
            const url = new URL("https://www.googleapis.com/youtube/v3/videos");
            url.searchParams.set("part", "contentDetails");
            url.searchParams.set("id", providerId);
            url.searchParams.set("key", apiKey);

            const response = await fetch(url.toString(), { cache: "no-store" });
            if (!response.ok) {
                return {
                    status: "UNKNOWN",
                    checkedAt: new Date().toISOString(),
                    source: "network",
                    reason: `YOUTUBE_VIDEOS_HTTP_${response.status}`,
                };
            }

            const payload = await response.json() as {
                items?: Array<{
                    contentDetails?: {
                        regionRestriction?: {
                            blocked?: string[];
                            allowed?: string[];
                        };
                    };
                }>;
            };
            const item = payload.items?.[0];
            if (!item) {
                return {
                    status: "UNKNOWN",
                    checkedAt: new Date().toISOString(),
                    source: "network",
                    reason: "YOUTUBE_VIDEO_NOT_FOUND",
                };
            }

            const restriction = item.contentDetails?.regionRestriction;
            const blocked = restriction?.blocked ?? [];
            const allowed = restriction?.allowed ?? [];
            const blockedSet = new Set(blocked.map((value) => value.toUpperCase()));
            const allowedSet = new Set(allowed.map((value) => value.toUpperCase()));

            if (blockedSet.has(normalizedMarket)) {
                return {
                    status: "UNAVAILABLE",
                    checkedAt: new Date().toISOString(),
                    source: "network",
                    reason: "YOUTUBE_REGION_BLOCKED",
                };
            }

            if (allowedSet.size > 0 && !allowedSet.has(normalizedMarket)) {
                return {
                    status: "UNAVAILABLE",
                    checkedAt: new Date().toISOString(),
                    source: "network",
                    reason: "YOUTUBE_REGION_NOT_ALLOWED",
                };
            }

            return {
                status: "AVAILABLE",
                checkedAt: new Date().toISOString(),
                source: "network",
                reason: allowedSet.size > 0 ? "YOUTUBE_REGION_ALLOWED" : "YOUTUBE_NO_REGION_RESTRICTION",
            };
        } catch {
            return {
                status: "UNKNOWN",
                checkedAt: new Date().toISOString(),
                source: "network",
                reason: "YOUTUBE_MARKET_AVAILABILITY_UNKNOWN",
            };
        }
    },
};
