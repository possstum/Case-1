import { buildCandidatePool, CandidateSeed, SeedSource } from "../lib/services/missingRuIngestionService";

function makeCandidate(input: {
    seedSource: SeedSource;
    provider: "youtube" | "yandex";
    providerId: string;
    title: string;
    artist: string;
    discoveredAt: string;
    canonicalId?: string;
    releaseDate?: string;
}): CandidateSeed {
    return {
        seedSource: input.seedSource,
        canonicalId: input.canonicalId ?? null,
        provider: input.provider,
        providerId: input.providerId,
        title: input.title,
        artist: input.artist,
        coverUrl: null,
        releaseDate: input.releaseDate ? new Date(input.releaseDate) : null,
        externalUrl: null,
        discoveredAt: new Date(input.discoveredAt),
        releaseType: "track",
    };
}

describe("missing RU candidate pool", () => {
    test("dedupes by canonical/text bucket and respects maxPerSeed distribution", () => {
        const pooled = buildCandidatePool({
            seedsBySource: {
                db_recent: [
                    makeCandidate({
                        seedSource: "db_recent",
                        canonicalId: "rel_same",
                        provider: "youtube",
                        providerId: "yt_a1",
                        title: "Same Song",
                        artist: "Artist A",
                        discoveredAt: "2026-03-10T10:00:00.000Z",
                        releaseDate: "2026-03-01T00:00:00.000Z",
                    }),
                    makeCandidate({
                        seedSource: "db_recent",
                        canonicalId: "rel_same",
                        provider: "youtube",
                        providerId: "yt_a2",
                        title: "Same Song",
                        artist: "Artist A",
                        discoveredAt: "2026-03-10T09:59:00.000Z",
                        releaseDate: "2026-03-01T00:00:00.000Z",
                    }),
                    makeCandidate({
                        seedSource: "db_recent",
                        provider: "yandex",
                        providerId: "ya_a3",
                        title: "Unique DB",
                        artist: "Artist A",
                        discoveredAt: "2026-03-10T09:58:00.000Z",
                        releaseDate: "2026-03-01T00:00:00.000Z",
                    }),
                ],
                discovery_feed: [
                    makeCandidate({
                        seedSource: "discovery_feed",
                        provider: "youtube",
                        providerId: "yt_b1",
                        title: "Duplicate Text",
                        artist: "Artist B",
                        discoveredAt: "2026-03-10T09:57:00.000Z",
                        releaseDate: "2026-03-02T00:00:00.000Z",
                    }),
                    makeCandidate({
                        seedSource: "discovery_feed",
                        provider: "yandex",
                        providerId: "ya_b2",
                        title: "Duplicate Text",
                        artist: "Artist B",
                        discoveredAt: "2026-03-10T09:56:00.000Z",
                        releaseDate: "2026-03-03T00:00:00.000Z",
                    }),
                    makeCandidate({
                        seedSource: "discovery_feed",
                        provider: "youtube",
                        providerId: "yt_b3",
                        title: "Unique Discovery",
                        artist: "Artist B",
                        discoveredAt: "2026-03-10T09:55:00.000Z",
                        releaseDate: "2026-03-04T00:00:00.000Z",
                    }),
                ],
                youtube_seed: [
                    makeCandidate({
                        seedSource: "youtube_seed",
                        provider: "youtube",
                        providerId: "yt_c1",
                        title: "Unique YT 1",
                        artist: "Artist C",
                        discoveredAt: "2026-03-10T09:54:00.000Z",
                    }),
                    makeCandidate({
                        seedSource: "youtube_seed",
                        provider: "youtube",
                        providerId: "yt_c2",
                        title: "Unique YT 2",
                        artist: "Artist C",
                        discoveredAt: "2026-03-10T09:53:00.000Z",
                    }),
                ],
                yandex_seed: [
                    makeCandidate({
                        seedSource: "yandex_seed",
                        provider: "yandex",
                        providerId: "ya_d1",
                        title: "Unique YA 1",
                        artist: "Artist D",
                        discoveredAt: "2026-03-10T09:52:00.000Z",
                    }),
                    makeCandidate({
                        seedSource: "yandex_seed",
                        provider: "yandex",
                        providerId: "ya_d2",
                        title: "Unique YA 2",
                        artist: "Artist D",
                        discoveredAt: "2026-03-10T09:51:00.000Z",
                    }),
                ],
            },
            maxCandidates: 6,
            maxPerSeed: 2,
        });

        expect(pooled.candidates).toHaveLength(6);
        expect(pooled.candidatesBySeedSource.db_recent).toBeLessThanOrEqual(2);
        expect(pooled.candidatesBySeedSource.discovery_feed).toBeLessThanOrEqual(2);
        expect(pooled.candidatesBySeedSource.youtube_seed).toBeLessThanOrEqual(2);
        expect(pooled.candidatesBySeedSource.yandex_seed).toBeLessThanOrEqual(2);

        const providerKeys = pooled.candidates.map((candidate) => `${candidate.provider}:${candidate.providerId}`);
        expect(new Set(providerKeys).size).toBe(providerKeys.length);
        expect(providerKeys).toContain("youtube:yt_a1");
        expect(providerKeys).not.toContain("youtube:yt_a2");
    });
});
