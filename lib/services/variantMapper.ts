import { CatalogProvider, ReleaseItem, ReleaseSourceVariant } from "@/lib/contracts/domain";
import { NormalizedReleaseVariant } from "@/types/integration";

function normalizeProvider(value: string | null | undefined): CatalogProvider {
    switch (value) {
        case "spotify":
        case "apple_music":
        case "youtube":
        case "yandex":
            return value;
        default:
            return "youtube";
    }
}

export function normalizedToReleaseVariant(variant: NormalizedReleaseVariant): ReleaseSourceVariant {
    const provider = variant.provider ?? variant.sourceProvider;
    const providerId = variant.providerId ?? variant.sourceId;
    const streamUrl = variant.streamUrl ?? variant.previewUrl ?? undefined;
    const streamType = variant.streamType ?? (streamUrl ? "direct_audio" : undefined);

    return {
        provider,
        providerId,
        externalUrl: variant.externalUrl ?? variant.url,
        durationMs: variant.durationMs,
        releaseYear: variant.releaseYear,
        isrc: variant.isrc,
        upc: variant.upc,
        isPlayable: Boolean(variant.previewUrl || variant.streamUrl || variant.embedUrl),
        streamType,
        streamUrl,
        streamExpiresAt: variant.streamExpiresAt,
        sourceProvider: variant.sourceProvider,
        sourceId: variant.sourceId,
        url: variant.url,
        embedUrl: variant.embedUrl,
        previewUrl: variant.previewUrl,
        previewKind: variant.previewKind,
        title: variant.title,
        artist: variant.artist,
        coverUrl: variant.coverUrl,
        isAvailable: variant.isAvailable,
        releaseType: variant.releaseType,
    };
}

interface PrismaVariantLike {
    sourceProvider: string;
    sourceId: string;
    provider?: string | null;
    providerId?: string | null;
    externalUrl?: string | null;
    market?: string | null;
    durationMs?: number | null;
    isrc?: string | null;
    upc?: string | null;
    isPlayable?: boolean | null;
    streamType?: string | null;
    streamUrl?: string | null;
    streamExpiresAt?: Date | null;
    title?: string | null;
    artist?: string | null;
    coverUrl?: string | null;
    url: string | null;
}

interface PrismaReleaseLike {
    id: string;
    title: string;
    artist: string;
    coverUrl: string | null;
    variants: PrismaVariantLike[];
}

function toStreamType(
    value: string | null | undefined
): ReleaseSourceVariant["streamType"] {
    if (
        value === "direct_audio"
        || value === "youtube_extract"
        || value === "vk_extract"
        || value === "telegram_extract"
        || value === "soundcloud_extract"
    ) {
        return value;
    }

    return undefined;
}

function buildLegacyEmbedUrl(provider: CatalogProvider, providerId: string): string | null {
    if (provider === "youtube") {
        return `https://www.youtube.com/embed/${providerId}?autoplay=0`;
    }
    if (provider === "spotify") {
        return `https://open.spotify.com/embed/track/${providerId}?theme=0`;
    }
    if (provider === "yandex") {
        return `https://music.yandex.ru/iframe/#track/${providerId}`;
    }
    return null;
}

export function prismaReleaseToDomain(item: PrismaReleaseLike): ReleaseItem {
    return {
        id: item.id,
        canonicalTitle: item.title,
        canonicalArtist: item.artist,
        coverUrl: item.coverUrl,
        variants: item.variants.map((variant) => ({
            provider: normalizeProvider(variant.provider ?? variant.sourceProvider),
            providerId: variant.providerId ?? variant.sourceId,
            externalUrl: variant.externalUrl ?? variant.url ?? undefined,
            market: variant.market ?? undefined,
            durationMs: variant.durationMs ?? undefined,
            isrc: variant.isrc ?? undefined,
            upc: variant.upc ?? undefined,
            streamType: toStreamType(variant.streamType),
            streamUrl: variant.streamUrl ?? undefined,
            streamExpiresAt: variant.streamExpiresAt ? variant.streamExpiresAt.toISOString() : undefined,
            sourceProvider: normalizeProvider(variant.sourceProvider),
            sourceId: variant.sourceId,
            url: variant.url ?? "",
            embedUrl: buildLegacyEmbedUrl(normalizeProvider(variant.provider ?? variant.sourceProvider), variant.providerId ?? variant.sourceId),
            previewUrl: toStreamType(variant.streamType) === "direct_audio"
                ? (variant.streamUrl ?? null)
                : null,
            previewKind: toStreamType(variant.streamType) === "direct_audio" ? "DIRECT_URL" : "NONE",
            title: variant.title ?? undefined,
            artist: variant.artist ?? undefined,
            coverUrl: variant.coverUrl ?? undefined,
            isPlayable: Boolean(variant.isPlayable || variant.streamUrl),
        })),
    };
}
