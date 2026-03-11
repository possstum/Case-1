import { ProviderAdapter } from "@/lib/contracts/adapters";
import { AvailabilityCheckResult, AvailabilityStatus } from "@/lib/contracts/domain";
import { searchTracks as searchSpotifyTracks, searchAlbums as searchSpotifyAlbums } from "@/lib/integrations/spotify";
import { NormalizedReleaseVariant } from "@/types/integration";

function buildAvailability(market: string | undefined): AvailabilityCheckResult {
    const status: AvailabilityStatus = market?.toUpperCase() === "RU" ? "UNAVAILABLE" : "AVAILABLE";
    return {
        status,
        checkedAt: new Date().toISOString(),
        source: "network",
        reason: status === "UNAVAILABLE" ? "SPOTIFY_NOT_OPERATING_IN_HOME_MARKET" : undefined,
    };
}

function normalize(variant: NormalizedReleaseVariant): NormalizedReleaseVariant {
    return {
        ...variant,
        provider: "spotify",
        providerId: variant.sourceId,
        externalUrl: variant.url,
        isPlayable: Boolean(variant.previewUrl),
    };
}

async function searchSpotifyTracksPaged(query: string, limit: number): Promise<NormalizedReleaseVariant[]> {
    const pageSize = 50;
    const maxPages = 5;
    const target = Math.max(1, Math.floor(limit));
    const rows: NormalizedReleaseVariant[] = [];
    const seen = new Set<string>();

    for (let page = 0; page < maxPages && rows.length < target; page++) {
        const pageRows = await searchSpotifyTracks(query, Math.min(pageSize, target - rows.length), page * pageSize);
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

async function searchSpotifyAlbumsPaged(query: string, limit: number): Promise<NormalizedReleaseVariant[]> {
    const pageSize = 50;
    const maxPages = 5;
    const target = Math.max(1, Math.floor(limit));
    const rows: NormalizedReleaseVariant[] = [];
    const seen = new Set<string>();

    for (let page = 0; page < maxPages && rows.length < target; page++) {
        const pageRows = await searchSpotifyAlbums(query, Math.min(pageSize, target - rows.length), page * pageSize);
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

export const spotifyAdapter: ProviderAdapter = {
    provider: "spotify",

    async search(query, types, _market, limit = 10, _context) {
        const wantsTracks = types.includes("track");
        const wantsAlbums = types.includes("album");
        const shouldSearchTracks = wantsTracks || (!wantsTracks && !wantsAlbums);
        const shouldSearchAlbums = wantsAlbums;

        const trackLimit = shouldSearchTracks && shouldSearchAlbums ? Math.max(1, Math.ceil(limit / 2)) : limit;
        const albumLimit = shouldSearchTracks && shouldSearchAlbums ? Math.max(1, limit - trackLimit) : limit;

        const [trackRows, albumRows] = await Promise.all([
            shouldSearchTracks ? searchSpotifyTracksPaged(query, trackLimit) : Promise.resolve([]),
            shouldSearchAlbums ? searchSpotifyAlbumsPaged(query, albumLimit) : Promise.resolve([]),
        ]);

        return [...trackRows, ...albumRows]
            .slice(0, limit)
            .map(normalize);
    },

    async checkAvailability(_providerId, market) {
        return buildAvailability(market);
    },
};
