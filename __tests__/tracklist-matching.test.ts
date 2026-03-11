import { computeTracklistDiff } from "../lib/services/tracklistMissingService";

describe("tracklist matching", () => {
    test("matches tracks with fuzzy title and duration tolerance", () => {
        const result = computeTracklistDiff({
            homeTracks: [
                { title: "Night Drive feat Nova", artist: "Orbital Sun", durationMs: 181000, position: 1 },
            ],
            compareTracks: [
                { title: "Night Drive (feat. Nova)", artist: "Orbital Sun", durationMs: 183500, position: 1 },
            ],
        });

        expect(result.stats.homeCount).toBe(1);
        expect(result.stats.compareCount).toBe(1);
        expect(result.stats.matchedCount).toBe(1);
        expect(result.stats.missingCount).toBe(0);
        expect(result.missingTracks).toHaveLength(0);
    });

    test("marks duration mismatch as missing when delta exceeds tolerance", () => {
        const result = computeTracklistDiff({
            homeTracks: [
                { title: "Afterlight", artist: "Mira", durationMs: 180000, position: 1 },
            ],
            compareTracks: [
                { title: "Afterlight", artist: "Mira", durationMs: 188500, position: 1 },
            ],
        });

        expect(result.stats.matchedCount).toBe(0);
        expect(result.stats.missingCount).toBe(1);
        expect(result.missingTracks[0].reason).toBe("DURATION_MISMATCH");
    });

    test("marks artist mismatch when title matches but artist does not", () => {
        const result = computeTracklistDiff({
            homeTracks: [
                { title: "Parallel Lines", artist: "Solar Echo", durationMs: 210000, position: 1 },
            ],
            compareTracks: [
                { title: "Parallel Lines", artist: "Crimson Vale", durationMs: 210000, position: 1 },
            ],
        });

        expect(result.stats.matchedCount).toBe(0);
        expect(result.stats.missingCount).toBe(1);
        expect(result.missingTracks[0].reason).toBe("ARTIST_MISMATCH");
    });
});
