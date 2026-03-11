/**
 * Apple Music Integration
 * Implements read-only search and preview via the Apple Music Catalog Search API.
 */

import { NormalizedReleaseVariant } from "@/types/integration";
import { getAppleMusicDeveloperToken } from "@/lib/config/runtimeEnv";

interface AppleArtwork {
    url?: string;
}

interface ApplePreview {
    url?: string;
}

interface AppleSongAttributes {
    name?: string;
    artistName?: string;
    url?: string;
    previews?: ApplePreview[];
    artwork?: AppleArtwork;
    durationInMillis?: number;
    releaseDate?: string;
    isrc?: string;
}

interface AppleAlbumAttributes {
    name?: string;
    artistName?: string;
    url?: string;
    artwork?: AppleArtwork;
    releaseDate?: string;
    upc?: string;
}

interface AppleSong {
    id: string;
    attributes?: AppleSongAttributes;
}

interface AppleAlbum {
    id: string;
    attributes?: AppleAlbumAttributes;
}

interface AppleSearchResponse {
    results?: {
        songs?: { data?: AppleSong[] };
        albums?: { data?: AppleAlbum[] };
    };
}

interface AppleChartsResponse {
    results?: {
        songs?: Array<{ data?: AppleSong[] }>;
    };
}

const APPLE_MAX_PAGE_SIZE = 25;

function normalizePageLimit(limit: number): number {
    return Math.max(1, Math.min(APPLE_MAX_PAGE_SIZE, Math.floor(limit)));
}

function getDeveloperToken(): string | null {
    const token = getAppleMusicDeveloperToken();
    if (!token) {
        console.warn("Apple Music integration disabled: provide APPLE_MUSIC_DEV_TOKEN (or APPLE_MUSIC_DEVELOPER_TOKEN).");
        return null;
    }
    return token;
}

function formatArtworkUrl(url: string | undefined, size = 300): string | null {
    if (!url) return null;
    return url.replace("{w}", size.toString()).replace("{h}", size.toString());
}

function enrichVariant(base: Omit<NormalizedReleaseVariant, "sourceProvider">): NormalizedReleaseVariant {
    return {
        ...base,
        sourceProvider: "apple_music",
        provider: "apple_music",
        providerId: base.sourceId,
        externalUrl: base.url,
        isPlayable: Boolean(base.previewUrl),
    };
}

export async function searchTracks(query: string, storefront = "us", limit = 10, offset = 0): Promise<NormalizedReleaseVariant[]> {
    const token = getDeveloperToken();
    if (!token) return [];

    const url = new URL(`https://api.music.apple.com/v1/catalog/${storefront}/search`);
    url.searchParams.append("term", query.replace(/\s+/g, "+"));
    url.searchParams.append("types", "songs");
    url.searchParams.append("limit", normalizePageLimit(limit).toString());
    if (offset > 0) {
        url.searchParams.append("offset", Math.max(0, Math.floor(offset)).toString());
    }

    const response = await fetch(url.toString(), {
        headers: {
            Authorization: `Bearer ${token}`,
        },
    });

    if (!response.ok) {
        console.error("Apple Music Track Error:", await response.text());
        throw new Error(`Failed to search Apple Music tracks: ${response.status}`);
    }

    const data = await response.json() as AppleSearchResponse;
    const songs = data.results?.songs?.data ?? [];

    return songs.map((song) => {
        const previewUrl = song.attributes?.previews?.[0]?.url ?? null;

        return enrichVariant({
            sourceId: song.id,
            url: song.attributes?.url || "",
            embedUrl: null,
            previewUrl,
            previewKind: previewUrl ? "DIRECT_URL" : "NONE",
            title: song.attributes?.name || "Unknown Title",
            artist: song.attributes?.artistName || "Unknown Artist",
            coverUrl: formatArtworkUrl(song.attributes?.artwork?.url),
            durationMs: song.attributes?.durationInMillis,
            releaseYear: song.attributes?.releaseDate ? parseInt(song.attributes.releaseDate.split("-")[0], 10) : undefined,
            isrc: song.attributes?.isrc,
            releaseType: "track",
        });
    });
}

export async function searchAlbums(query: string, storefront = "us", limit = 10, offset = 0): Promise<NormalizedReleaseVariant[]> {
    const token = getDeveloperToken();
    if (!token) return [];

    const url = new URL(`https://api.music.apple.com/v1/catalog/${storefront}/search`);
    url.searchParams.append("term", query.replace(/\s+/g, "+"));
    url.searchParams.append("types", "albums");
    url.searchParams.append("limit", normalizePageLimit(limit).toString());
    if (offset > 0) {
        url.searchParams.append("offset", Math.max(0, Math.floor(offset)).toString());
    }

    const response = await fetch(url.toString(), {
        headers: {
            Authorization: `Bearer ${token}`,
        },
    });

    if (!response.ok) {
        console.error("Apple Music Album Error:", await response.text());
        throw new Error(`Failed to search Apple Music albums: ${response.status}`);
    }

    const data = await response.json() as AppleSearchResponse;
    const albums = data.results?.albums?.data ?? [];

    return albums.map((album) => enrichVariant({
        sourceId: album.id,
        url: album.attributes?.url || "",
        embedUrl: null,
        previewUrl: null,
        previewKind: "NONE",
        title: album.attributes?.name || "Unknown Title",
        artist: album.attributes?.artistName || "Unknown Artist",
        coverUrl: formatArtworkUrl(album.attributes?.artwork?.url),
        releaseYear: album.attributes?.releaseDate ? parseInt(album.attributes.releaseDate.split("-")[0], 10) : undefined,
        upc: album.attributes?.upc,
        releaseType: "album",
    }));
}

export async function getAppleCharts(storefront = "us", limit = 20): Promise<NormalizedReleaseVariant[]> {
    const token = getDeveloperToken();
    if (!token) return [];

    const url = new URL(`https://api.music.apple.com/v1/catalog/${storefront}/charts`);
    url.searchParams.append("types", "songs");
    url.searchParams.append("limit", limit.toString());

    const response = await fetch(url.toString(), {
        headers: {
            Authorization: `Bearer ${token}`,
        },
    });

    if (!response.ok) {
        console.error("Apple Music Charts Error:", await response.text());
        throw new Error(`Failed to get Apple Music charts: ${response.status}`);
    }

    const data = await response.json() as AppleChartsResponse;
    const songs = data.results?.songs?.[0]?.data ?? [];

    return songs.map((song) => {
        const previewUrl = song.attributes?.previews?.[0]?.url ?? null;

        return enrichVariant({
            sourceId: song.id,
            url: song.attributes?.url || "",
            embedUrl: null,
            previewUrl,
            previewKind: previewUrl ? "DIRECT_URL" : "NONE",
            title: song.attributes?.name || "Unknown Title",
            artist: song.attributes?.artistName || "Unknown Artist",
            coverUrl: formatArtworkUrl(song.attributes?.artwork?.url),
            durationMs: song.attributes?.durationInMillis,
            releaseYear: song.attributes?.releaseDate ? parseInt(song.attributes.releaseDate.split("-")[0], 10) : undefined,
            isrc: song.attributes?.isrc,
            releaseType: "track",
        });
    });
}
