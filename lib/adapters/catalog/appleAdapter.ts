import { ProviderAdapter } from "@/lib/contracts/adapters";
import { AvailabilityCheckResult, AvailabilityStatus } from "@/lib/contracts/domain";
import { searchTracks as searchAppleTracks, searchAlbums as searchAppleAlbums } from "@/lib/integrations/apple";
import { NormalizedReleaseVariant } from "@/types/integration";

function toStorefront(market?: string): string {
    if (!market) return "us";
    const m = market.toUpperCase();
    if (m === "GB") return "gb";
    if (m === "DE") return "de";
    if (m === "RU") return "ru";
    return "us";
}

function buildAvailability(market: string | undefined): AvailabilityCheckResult {
    const status: AvailabilityStatus = market?.toUpperCase() === "RU" ? "UNAVAILABLE" : "AVAILABLE";
    return {
        status,
        checkedAt: new Date().toISOString(),
        source: "network",
        reason: status === "UNAVAILABLE" ? "APPLE_MUSIC_NOT_OPERATING_IN_HOME_MARKET" : undefined,
    };
}

function normalize(variant: NormalizedReleaseVariant): NormalizedReleaseVariant {
    return {
        ...variant,
        provider: "apple_music",
        providerId: variant.sourceId,
        externalUrl: variant.url,
        isPlayable: Boolean(variant.previewUrl),
    };
}

async function searchAppleTracksPaged(query: string, storefront: string, limit: number): Promise<NormalizedReleaseVariant[]> {
    const pageSize = 25;
    const maxPages = 5;
    const target = Math.max(1, Math.floor(limit));
    const rows: NormalizedReleaseVariant[] = [];
    const seen = new Set<string>();

    for (let page = 0; page < maxPages && rows.length < target; page++) {
        const offset = page * pageSize;
        const pageRows = await searchAppleTracks(query, storefront, Math.min(pageSize, target - rows.length), offset);
        if (pageRows.length === 0) break;
        for (const row of pageRows) {
            const key = row.providerId ?? row.sourceId;
            if (seen.has(key)) continue;
            seen.add(key);
            rows.push(row);
        }
        if (pageRows.length < pageSize) break;
    }

    return rows.slice(0, target);
}

async function searchAppleAlbumsPaged(query: string, storefront: string, limit: number): Promise<NormalizedReleaseVariant[]> {
    const pageSize = 25;
    const maxPages = 5;
    const target = Math.max(1, Math.floor(limit));
    const rows: NormalizedReleaseVariant[] = [];
    const seen = new Set<string>();

    for (let page = 0; page < maxPages && rows.length < target; page++) {
        const offset = page * pageSize;
        const pageRows = await searchAppleAlbums(query, storefront, Math.min(pageSize, target - rows.length), offset);
        if (pageRows.length === 0) break;
        for (const row of pageRows) {
            const key = row.providerId ?? row.sourceId;
            if (seen.has(key)) continue;
            seen.add(key);
            rows.push(row);
        }
        if (pageRows.length < pageSize) break;
    }

    return rows.slice(0, target);
}

export const appleAdapter: ProviderAdapter = {
    provider: "apple_music",

    async search(query, types, market, limit = 10, _context) {
        const storefront = toStorefront(market);
        const wantsTracks = types.includes("track");
        const wantsAlbums = types.includes("album");
        const shouldSearchTracks = wantsTracks || (!wantsTracks && !wantsAlbums);
        const shouldSearchAlbums = wantsAlbums;

        const trackLimit = shouldSearchTracks && shouldSearchAlbums ? Math.max(1, Math.ceil(limit / 2)) : limit;
        const albumLimit = shouldSearchTracks && shouldSearchAlbums ? Math.max(1, limit - trackLimit) : limit;

        const [trackRows, albumRows] = await Promise.all([
            shouldSearchTracks ? searchAppleTracksPaged(query, storefront, trackLimit) : Promise.resolve([]),
            shouldSearchAlbums ? searchAppleAlbumsPaged(query, storefront, albumLimit) : Promise.resolve([]),
        ]);

        return [...trackRows, ...albumRows]
            .slice(0, limit)
            .map(normalize);
    },

    async checkAvailability(_providerId, market) {
        return buildAvailability(market);
    },
};
