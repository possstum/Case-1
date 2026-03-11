import { CatalogProvider, ReleaseSourceVariant } from "@/lib/contracts/domain";
import { SearchProviderDataSource } from "@/lib/contracts/api";

export interface SearchVariantMeta {
    dataSource?: SearchProviderDataSource;
    degradedReason?: string;
}

export interface NormalizedReleaseVariant extends ReleaseSourceVariant {
    sourceProvider: CatalogProvider;
    sourceId: string;
    url: string;
    embedUrl: string | null;
    previewUrl: string | null;
    previewKind: "EMBED_IFRAME" | "DIRECT_URL" | "NONE";
    title: string;
    artist: string;
    coverUrl: string | null;
    durationMs?: number;
    releaseYear?: number;
    isrc?: string;
    upc?: string;
    isAvailable?: boolean;
    searchMeta?: SearchVariantMeta;
}

export function asProvider(v: NormalizedReleaseVariant): CatalogProvider {
    return v.provider ?? v.sourceProvider;
}

export function asProviderId(v: NormalizedReleaseVariant): string {
    return v.providerId ?? v.sourceId;
}
