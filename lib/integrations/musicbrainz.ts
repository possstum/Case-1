export interface MusicBrainzReleaseCandidate {
    mbid: string;
    title: string;
    artist: string;
    date: string | null;
    trackCount: number | null;
}

export interface MusicBrainzTrack {
    title: string;
    artist: string | null;
    position: number;
    durationMs: number | null;
    recordingId: string | null;
}

export interface MusicBrainzReleaseTracklist {
    mbid: string;
    title: string;
    artist: string | null;
    date: string | null;
    trackCount: number | null;
    tracks: MusicBrainzTrack[];
}

interface MusicBrainzReleaseSearchResponse {
    releases?: Array<{
        id: string;
        title: string;
        date?: string;
        "track-count"?: number;
        "artist-credit"?: Array<{
            name?: string;
            artist?: {
                name?: string;
            };
        }>;
    }>;
}

interface MusicBrainzReleaseResponse {
    id: string;
    title: string;
    date?: string;
    "track-count"?: number;
    "artist-credit"?: Array<{
        name?: string;
        artist?: {
            name?: string;
        };
    }>;
    media?: Array<{
        tracks?: Array<{
            title: string;
            number?: string;
            position?: number;
            length?: number;
            recording?: {
                id?: string;
                title?: string;
                length?: number;
            };
            "artist-credit"?: Array<{
                name?: string;
                artist?: {
                    name?: string;
                };
            }>;
        }>;
    }>;
}

function toArtistName(credit: Array<{ name?: string; artist?: { name?: string } }> | undefined): string {
    const names = (credit ?? [])
        .map((item) => item.artist?.name ?? item.name ?? "")
        .map((value) => value.trim())
        .filter(Boolean);
    return names.join(", ");
}

function parseTrackPosition(rawPosition: string | number | undefined, fallback: number): number {
    if (typeof rawPosition === "number" && Number.isFinite(rawPosition) && rawPosition > 0) {
        return Math.floor(rawPosition);
    }
    if (typeof rawPosition === "string") {
        const match = rawPosition.match(/\d+/);
        if (match) {
            const parsed = Number(match[0]);
            if (Number.isFinite(parsed) && parsed > 0) {
                return Math.floor(parsed);
            }
        }
    }
    return fallback;
}

function musicBrainzHeaders(): Record<string, string> {
    return {
        "User-Agent": process.env.MUSICBRAINZ_USER_AGENT?.trim()
            || "Antigravity/1.0 (https://example.com; antigravity@example.com)",
        Accept: "application/json",
    };
}

function buildReleaseSearchQuery(input: {
    title: string;
    artist: string;
    date?: string | null;
    trackCount?: number | null;
}): string {
    const clauses = [
        `release:\"${input.title.replace(/\"/g, " ")}\"`,
        `artist:\"${input.artist.replace(/\"/g, " ")}\"`,
    ];
    if (input.date) {
        const year = input.date.slice(0, 4);
        if (/^\d{4}$/.test(year)) {
            clauses.push(`date:${year}`);
        }
    }
    if (typeof input.trackCount === "number" && input.trackCount > 0) {
        clauses.push(`tracks:${Math.floor(input.trackCount)}`);
    }

    return clauses.join(" AND ");
}

export async function searchMusicBrainzReleases(input: {
    title: string;
    artist: string;
    date?: string | null;
    trackCount?: number | null;
    limit?: number;
}): Promise<MusicBrainzReleaseCandidate[]> {
    const limit = Math.max(1, Math.min(20, Math.floor(input.limit ?? 10)));
    const query = buildReleaseSearchQuery(input);
    const url = new URL("https://musicbrainz.org/ws/2/release/");
    url.searchParams.set("query", query);
    url.searchParams.set("fmt", "json");
    url.searchParams.set("limit", String(limit));

    const response = await fetch(url.toString(), {
        headers: musicBrainzHeaders(),
    });

    if (!response.ok) {
        throw new Error(`MUSICBRAINZ_SEARCH_FAILED_${response.status}`);
    }

    const payload = await response.json() as MusicBrainzReleaseSearchResponse;
    const releases = payload.releases ?? [];
    return releases.map((release) => ({
        mbid: release.id,
        title: release.title,
        artist: toArtistName(release["artist-credit"]),
        date: release.date ?? null,
        trackCount: typeof release["track-count"] === "number" ? release["track-count"] : null,
    }));
}

export async function fetchMusicBrainzReleaseTracklist(mbid: string): Promise<MusicBrainzReleaseTracklist | null> {
    const normalizedMbid = mbid.trim();
    if (!normalizedMbid) return null;

    const url = new URL(`https://musicbrainz.org/ws/2/release/${encodeURIComponent(normalizedMbid)}`);
    url.searchParams.set("inc", "recordings+artist-credits");
    url.searchParams.set("fmt", "json");

    const response = await fetch(url.toString(), {
        headers: musicBrainzHeaders(),
    });

    if (!response.ok) {
        if (response.status === 404) return null;
        throw new Error(`MUSICBRAINZ_RELEASE_FAILED_${response.status}`);
    }

    const payload = await response.json() as MusicBrainzReleaseResponse;
    const tracks: MusicBrainzTrack[] = [];
    let fallbackPosition = 1;

    for (const medium of payload.media ?? []) {
        for (const track of medium.tracks ?? []) {
            const position = parseTrackPosition(track.position ?? track.number, fallbackPosition);
            fallbackPosition += 1;

            tracks.push({
                title: track.title ?? track.recording?.title ?? "",
                artist: toArtistName(track["artist-credit"]) || null,
                position,
                durationMs: typeof track.length === "number"
                    ? track.length
                    : typeof track.recording?.length === "number"
                        ? track.recording.length
                        : null,
                recordingId: track.recording?.id ?? null,
            });
        }
    }

    return {
        mbid: payload.id,
        title: payload.title,
        artist: toArtistName(payload["artist-credit"]) || null,
        date: payload.date ?? null,
        trackCount: typeof payload["track-count"] === "number" ? payload["track-count"] : null,
        tracks,
    };
}

export interface MusicBrainzClient {
    searchReleases(input: {
        title: string;
        artist: string;
        date?: string | null;
        trackCount?: number | null;
        limit?: number;
    }): Promise<MusicBrainzReleaseCandidate[]>;
    fetchReleaseTracklist(mbid: string): Promise<MusicBrainzReleaseTracklist | null>;
}

export const musicBrainzClient: MusicBrainzClient = {
    searchReleases: searchMusicBrainzReleases,
    fetchReleaseTracklist: fetchMusicBrainzReleaseTracklist,
};
