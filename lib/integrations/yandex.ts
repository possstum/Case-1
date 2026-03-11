/**
 * Yandex Music Integration
 * Uses unofficial endpoints for catalog search.
 */

import { redis } from "@/lib/redis";
import { NormalizedReleaseVariant } from "@/types/integration";

const CACHE_TTL = 60 * 60 * 24 * 7;
const YANDEX_MAX_PAGE_SIZE = 50;

interface YandexTrack {
    id: number;
    title: string;
    coverUri?: string;
    albums?: Array<{ id: number }>;
    artists?: Array<{ name: string }>;
    previewDurationMilli?: number;
}

interface YandexAlbum {
    id: number;
    title: string;
    trackCount?: number;
    year?: number;
    artists?: Array<{ name: string }>;
}

interface YandexAlbumTrack {
    id: number;
    title: string;
    durationMs?: number;
    duration?: number;
    artists?: Array<{ name: string }>;
}

interface YandexSearchResponse {
    result?: {
        tracks?: {
            results?: YandexTrack[];
        };
        albums?: {
            results?: YandexAlbum[];
        };
    };
}

interface YandexTrackAvailabilityResponse {
    result?: Array<{ available?: boolean }>;
}

interface YandexAlbumWithTracksResponse {
    result?: {
        id: number;
        title: string;
        trackCount?: number;
        year?: number;
        artists?: Array<{ name: string }>;
        volumes?: YandexAlbumTrack[][];
    };
}

export interface YandexAlbumCandidate {
    albumId: string;
    title: string;
    artist: string;
    trackCount: number | null;
    year: number | null;
}

export interface YandexAlbumTrackRow {
    id: string;
    title: string;
    artist: string | null;
    position: number;
    durationMs: number | null;
}

export interface YandexAlbumTracklist {
    albumId: string;
    title: string;
    artist: string | null;
    trackCount: number | null;
    year: number | null;
    tracks: YandexAlbumTrackRow[];
}

function yandexRequestHeaders(): Record<string, string> {
    return {
        "User-Agent": "Yandex-Music-API",
        "X-Yandex-Music-Client": "YandexMusic/202",
    };
}

export async function searchTracks(query: string, limit = 10, page = 0): Promise<NormalizedReleaseVariant[]> {
    const url = new URL("https://api.music.yandex.net/search");
    url.searchParams.append("text", query);
    url.searchParams.append("type", "track");
    url.searchParams.append("page", String(Math.max(0, Math.floor(page))));
    url.searchParams.append("page-size", String(Math.max(1, Math.min(YANDEX_MAX_PAGE_SIZE, Math.floor(limit)))));
    url.searchParams.append("nococr", "false");

    const response = await fetch(url.toString(), {
        headers: yandexRequestHeaders(),
    });

    if (!response.ok) {
        console.error("Yandex Music Track Error:", await response.text());
        return [];
    }

    const data = await response.json() as YandexSearchResponse;
    const tracks = data.result?.tracks?.results ?? [];

    return tracks.slice(0, limit).map((track) => {
        const rawUri = track.coverUri ? `https://${track.coverUri}` : null;
        const coverUrl = rawUri ? rawUri.replace("%%", "400x400") : null;

        return {
            sourceProvider: "yandex",
            sourceId: String(track.id),
            provider: "yandex",
            providerId: String(track.id),
            externalUrl: `https://music.yandex.ru/album/${track.albums?.[0]?.id}/track/${track.id}`,
            isPlayable: Boolean(track.previewDurationMilli),
            url: `https://music.yandex.ru/album/${track.albums?.[0]?.id}/track/${track.id}`,
            embedUrl: `https://music.yandex.ru/iframe/#track/${track.id}/${track.albums?.[0]?.id}`,
            previewUrl: track.previewDurationMilli
                ? `https://music.yandex.ru/api/v2.1/handlers/track/${track.id}/track/download/m?hq=0`
                : null,
            previewKind: "EMBED_IFRAME",
            title: track.title,
            artist: track.artists?.map((artist) => artist.name).join(", ") || "Unknown Artist",
            coverUrl,
            releaseType: "track",
        };
    });
}

export async function isTrackAvailable(trackId: string): Promise<boolean> {
    const cacheKey = `ya_avail_${trackId}`;
    const cachedVal = await redis.get(cacheKey);

    if (cachedVal !== null) {
        return cachedVal === "1";
    }

    const url = new URL(`https://api.music.yandex.net/tracks/${trackId}`);
    try {
        const response = await fetch(url.toString(), {
            headers: yandexRequestHeaders(),
        });

        if (!response.ok) {
            await redis.setex(cacheKey, CACHE_TTL, "0");
            return false;
        }

        const data = await response.json() as YandexTrackAvailabilityResponse;
        const isAvail = data.result?.[0]?.available ? "1" : "0";

        await redis.setex(cacheKey, CACHE_TTL, isAvail);
        return isAvail === "1";
    } catch (error) {
        console.error("Error checking YM track availability:", error);
        return false;
    }
}

export async function searchAlbums(query: string, limit = 10): Promise<YandexAlbumCandidate[]> {
    const safeLimit = Math.max(1, Math.min(YANDEX_MAX_PAGE_SIZE, Math.floor(limit)));
    const url = new URL("https://api.music.yandex.net/search");
    url.searchParams.append("text", query);
    url.searchParams.append("type", "album");
    url.searchParams.append("page", "0");
    url.searchParams.append("page-size", String(safeLimit));
    url.searchParams.append("nococr", "false");

    const response = await fetch(url.toString(), {
        headers: yandexRequestHeaders(),
    });

    if (!response.ok) {
        console.error("Yandex Music Album Error:", await response.text());
        return [];
    }

    const data = await response.json() as YandexSearchResponse;
    const albums = data.result?.albums?.results ?? [];

    return albums.slice(0, safeLimit).map((album) => ({
        albumId: String(album.id),
        title: album.title,
        artist: album.artists?.map((artist) => artist.name).join(", ") ?? "",
        trackCount: typeof album.trackCount === "number" ? album.trackCount : null,
        year: typeof album.year === "number" ? album.year : null,
    }));
}

export async function fetchAlbumTracklist(albumId: string): Promise<YandexAlbumTracklist | null> {
    const normalizedAlbumId = albumId.trim();
    if (!normalizedAlbumId) return null;

    const url = new URL(`https://api.music.yandex.net/albums/${encodeURIComponent(normalizedAlbumId)}/with-tracks`);
    const response = await fetch(url.toString(), {
        headers: yandexRequestHeaders(),
    });

    if (!response.ok) {
        return null;
    }

    const data = await response.json() as YandexAlbumWithTracksResponse;
    const result = data.result;
    if (!result) return null;

    const volumes = result.volumes ?? [];
    const tracks: YandexAlbumTrackRow[] = [];
    let position = 1;

    for (const volume of volumes) {
        for (const track of volume ?? []) {
            const durationMs = typeof track.durationMs === "number"
                ? track.durationMs
                : typeof track.duration === "number"
                    ? Math.round(track.duration * 1000)
                    : null;

            tracks.push({
                id: String(track.id),
                title: track.title,
                artist: track.artists?.map((artist) => artist.name).join(", ") ?? null,
                position,
                durationMs,
            });
            position += 1;
        }
    }

    return {
        albumId: normalizedAlbumId,
        title: result.title,
        artist: result.artists?.map((artist) => artist.name).join(", ") ?? null,
        trackCount: typeof result.trackCount === "number" ? result.trackCount : null,
        year: typeof result.year === "number" ? result.year : null,
        tracks,
    };
}

export async function queueAvailabilityCheck(trackId: string) {
    const cacheKey = `ya_avail_${trackId}`;
    const exists = await redis.exists(cacheKey);

    if (!exists) {
        await redis.sadd("ya_avail_queue", trackId);
    }
}
