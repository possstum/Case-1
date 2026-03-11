/**
 * Spotify Integration
 * Implements read-only search and preview via Client Credentials Flow.
 */

import { NormalizedReleaseVariant } from "@/types/integration";
import { getSpotifyCredentials } from "@/lib/config/runtimeEnv";

let cachedToken: string | null = null;
let tokenExpiresAt = 0;

interface SpotifyArtist {
    name: string;
}

interface SpotifyImage {
    url: string;
}

interface SpotifyTrackItem {
    id: string;
    name: string;
    artists?: SpotifyArtist[];
    external_urls?: { spotify?: string };
    preview_url?: string | null;
    album?: {
        images?: SpotifyImage[];
        release_date?: string;
    };
    duration_ms?: number;
    external_ids?: { isrc?: string };
}

interface SpotifyAlbumItem {
    id: string;
    name: string;
    artists?: SpotifyArtist[];
    external_urls?: { spotify?: string };
    images?: SpotifyImage[];
    release_date?: string;
    external_ids?: { upc?: string };
}

interface SpotifyTracksResponse {
    tracks?: {
        items?: SpotifyTrackItem[];
    };
}

interface SpotifyAlbumsResponse {
    albums?: {
        items?: SpotifyAlbumItem[];
    };
}

const SPOTIFY_MAX_PAGE_SIZE = 50;

function normalizePageLimit(limit: number): number {
    return Math.max(1, Math.min(SPOTIFY_MAX_PAGE_SIZE, Math.floor(limit)));
}

async function getAccessToken(): Promise<string> {
    if (cachedToken && Date.now() < tokenExpiresAt) {
        return cachedToken;
    }

    const { clientId, clientSecret } = getSpotifyCredentials();
    if (!clientId || !clientSecret) {
        const missingKeys = [
            !clientId ? "SPOTIFY_CLIENT_ID" : "",
            !clientSecret ? "SPOTIFY_CLIENT_SECRET" : "",
        ].filter(Boolean);

        throw new Error(`Missing Spotify credentials: ${missingKeys.join(", ")}`);
    }

    const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

    const response = await fetch("https://accounts.spotify.com/api/token", {
        method: "POST",
        headers: {
            Authorization: `Basic ${basicAuth}`,
            "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
        cache: "no-store",
    });

    if (!response.ok) {
        console.error("Spotify Auth Error:", await response.text());
        throw new Error("Failed to get Spotify access token");
    }

    const data = await response.json() as { access_token: string; expires_in: number };
    cachedToken = data.access_token;
    tokenExpiresAt = Date.now() + (data.expires_in - 60) * 1000;

    return cachedToken;
}

function enrichVariant(base: Omit<NormalizedReleaseVariant, "sourceProvider">): NormalizedReleaseVariant {
    return {
        ...base,
        sourceProvider: "spotify",
        provider: "spotify",
        providerId: base.sourceId,
        externalUrl: base.url,
        isPlayable: Boolean(base.previewUrl),
    };
}

export async function searchTracks(query: string, limit = 10, offset = 0): Promise<NormalizedReleaseVariant[]> {
    const token = await getAccessToken();

    const url = new URL("https://api.spotify.com/v1/search");
    url.searchParams.append("q", query);
    url.searchParams.append("type", "track");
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
        console.error("Spotify Search Error:", await response.text());
        throw new Error("Failed to search Spotify tracks");
    }

    const data = await response.json() as SpotifyTracksResponse;
    const tracks = data.tracks?.items ?? [];

    return tracks.map((track) => enrichVariant({
        sourceId: track.id,
        url: track.external_urls?.spotify || "",
        embedUrl: `https://open.spotify.com/embed/track/${track.id}?theme=0`,
        previewUrl: track.preview_url ?? null,
        previewKind: "EMBED_IFRAME",
        title: track.name,
        artist: track.artists?.map((artist) => artist.name).join(", ") || "Unknown Artist",
        coverUrl: track.album?.images?.[0]?.url ?? null,
        durationMs: track.duration_ms,
        releaseYear: track.album?.release_date ? parseInt(track.album.release_date.split("-")[0], 10) : undefined,
        isrc: track.external_ids?.isrc,
        releaseType: "track",
    }));
}

export async function searchAlbums(query: string, limit = 10, offset = 0): Promise<NormalizedReleaseVariant[]> {
    const token = await getAccessToken();

    const url = new URL("https://api.spotify.com/v1/search");
    url.searchParams.append("q", query);
    url.searchParams.append("type", "album");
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
        console.error("Spotify Album Search Error:", await response.text());
        throw new Error("Failed to search Spotify albums");
    }

    const data = await response.json() as SpotifyAlbumsResponse;
    const albums = data.albums?.items ?? [];

    return albums.map((album) => enrichVariant({
        sourceId: album.id,
        url: album.external_urls?.spotify || "",
        embedUrl: `https://open.spotify.com/embed/album/${album.id}?theme=0`,
        previewUrl: null,
        previewKind: "EMBED_IFRAME",
        title: album.name,
        artist: album.artists?.map((artist) => artist.name).join(", ") || "Unknown Artist",
        coverUrl: album.images?.[0]?.url ?? null,
        releaseYear: album.release_date ? parseInt(album.release_date.split("-")[0], 10) : undefined,
        upc: album.external_ids?.upc,
        releaseType: "album",
    }));
}
