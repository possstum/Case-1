import { NextResponse } from "next/server";
import { ApiErrorCode } from "@/lib/observability/errors";
import { logger } from "@/lib/observability/logger";
import { AvailabilityStatus, CatalogProvider } from "@/lib/contracts/domain";
import { getReleaseItemById } from "@/lib/repositories/releaseRepository";
import { checkAvailabilityForVariant } from "@/lib/services/availabilityService";

type PlaybackVariant = {
    provider: CatalogProvider;
    providerId: string;
    previewUrl: string | null;
    embedUrl: string | null;
    sourceUrl: string | null;
    availability: AvailabilityStatus;
    availabilityReason?: string;
};

function normalizeMarket(value: string | null): string {
    const normalized = value?.trim().toUpperCase();
    if (!normalized || normalized.length !== 2) return "RU";
    return normalized;
}

function isCatalogProvider(value: string | undefined): value is CatalogProvider {
    return value === "spotify" || value === "apple_music" || value === "youtube" || value === "yandex";
}

function buildEmbedUrl(provider: CatalogProvider, providerId: string, currentEmbed?: string | null): string | null {
    if (currentEmbed) return currentEmbed;
    if (provider === "youtube") return `https://www.youtube.com/embed/${providerId}?autoplay=0`;
    if (provider === "spotify") return `https://open.spotify.com/embed/track/${providerId}?theme=0`;
    if (provider === "yandex") return `https://music.yandex.ru/iframe/#track/${providerId}`;
    return null;
}

function buildSourceUrl(url?: string, externalUrl?: string): string | null {
    return externalUrl ?? url ?? null;
}

function pickPlaybackVariant(variants: PlaybackVariant[]): PlaybackVariant | null {
    const available = variants.filter((variant) => variant.availability !== "UNAVAILABLE");
    const pool = available.length > 0 ? available : variants;

    return (
        pool.find((variant) => Boolean(variant.previewUrl))
        ?? pool.find((variant) => variant.provider === "youtube" && Boolean(variant.embedUrl))
        ?? pool.find((variant) => variant.provider === "spotify" && Boolean(variant.embedUrl))
        ?? pool.find((variant) => Boolean(variant.sourceUrl))
        ?? null
    );
}

export async function GET(
    req: Request,
    { params }: { params: Promise<{ entityId: string }> }
) {
    const requestId = crypto.randomUUID();

    try {
        const { entityId } = await params;
        if (!entityId) {
            return NextResponse.json(
                { success: false, errorCode: ApiErrorCode.VALIDATION_ERROR, requestId },
                { status: 400 }
            );
        }

        const market = normalizeMarket(new URL(req.url).searchParams.get("market"));
        const release = await getReleaseItemById(entityId);
        if (!release) {
            return NextResponse.json(
                { success: false, errorCode: ApiErrorCode.NOT_FOUND, requestId },
                { status: 404 }
            );
        }

        const seen = new Set<string>();
        const variants = release.variants
            .map((variant) => {
                const provider = variant.provider ?? variant.sourceProvider;
                const providerId = variant.providerId ?? variant.sourceId;
                if (!provider || !providerId || !isCatalogProvider(provider)) return null;

                const key = `${provider}:${providerId}`;
                if (seen.has(key)) return null;
                seen.add(key);

                const previewUrl = variant.previewUrl ?? (
                    variant.streamType === "direct_audio" ? (variant.streamUrl ?? null) : null
                );
                return {
                    provider,
                    providerId,
                    previewUrl,
                    embedUrl: buildEmbedUrl(provider, providerId, variant.embedUrl),
                    sourceUrl: buildSourceUrl(variant.url, variant.externalUrl),
                };
            })
            .filter((variant): variant is NonNullable<typeof variant> => Boolean(variant));

        const withAvailability: PlaybackVariant[] = await Promise.all(variants.map(async (variant) => {
            try {
                const checked = await checkAvailabilityForVariant({
                    provider: variant.provider,
                    providerId: variant.providerId,
                    market,
                });
                return {
                    ...variant,
                    availability: checked.status,
                    availabilityReason: checked.reason,
                };
            } catch {
                return {
                    ...variant,
                    availability: "UNKNOWN",
                };
            }
        }));

        const preferred = pickPlaybackVariant(withAvailability);
        if (!preferred) {
            return NextResponse.json(
                { success: false, errorCode: ApiErrorCode.STREAM_NOT_FOUND, requestId },
                { status: 404 }
            );
        }

        const availablePlatforms = Array.from(new Set(
            withAvailability
                .filter((variant) => variant.availability !== "UNAVAILABLE")
                .map((variant) => variant.provider)
        ));

        const fallbackLog = withAvailability
            .filter((variant) => variant.availability === "UNAVAILABLE")
            .map((variant) => `${variant.provider}:${variant.providerId}:${variant.availabilityReason ?? "UNAVAILABLE"}`);

        logger.info("Playback strategy resolved", {
            requestId,
            entityId,
            market,
            preferredPlatform: preferred.provider,
            availablePlatforms,
            variants: withAvailability.length,
            fallbackLog,
        });

        return NextResponse.json({
            success: true,
            requestId,
            entityId,
            market,
            previewUrl: preferred.previewUrl,
            embedUrl: preferred.embedUrl,
            sourceUrl: preferred.sourceUrl,
            preferredPlatform: preferred.provider,
            availablePlatforms,
            fallbackLog,
        });
    } catch (error) {
        logger.error("Playback strategy failed", error, { requestId });
        return NextResponse.json(
            { success: false, errorCode: ApiErrorCode.INTERNAL_ERROR, requestId },
            { status: 500 }
        );
    }
}
