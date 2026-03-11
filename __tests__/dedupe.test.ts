import { deduplicateVariants } from "../lib/pipeline/dedupe";
import { NormalizedReleaseVariant } from "../types/integration";
import { CatalogProvider } from "../lib/contracts/domain";

describe("pipeline: deduplication", () => {
    const createInput = (provider: CatalogProvider, id: string, title: string, artist: string, cover?: string): NormalizedReleaseVariant => ({
        sourceProvider: provider,
        provider,
        sourceId: id,
        providerId: id,
        externalUrl: `http://${provider}/${id}`,
        isPlayable: false,
        url: `http://${provider}/${id}`,
        embedUrl: null,
        previewUrl: null,
        previewKind: "NONE",
        title,
        artist,
        coverUrl: cover || null
    });

    test("Groups EXACT matches together", () => {
        const variants = [
            createInput("spotify", "s1", "Numb", "Linkin Park"),
            createInput("apple_music", "a1", "Numb", "Linkin Park"),
            createInput("youtube", "y1", "Numb (Official Video)", "Linkin Park")
        ];

        const { items, logs } = deduplicateVariants(variants);

        // All 3 should be merged into 1 unique ReleaseItem
        expect(items.length).toBe(1);
        expect(items[0].variants.length).toBe(3);

        // Audit Logs should contain 2 MERGED entries
        expect(logs.length).toBe(2);
        expect(logs.every(l => l.decision === "MERGED")).toBe(true);
    });

    test("Separates LIVE vs STUDIO versions via scoring variant penalty", () => {
        const variants = [
            createInput("spotify", "s1", "Numb", "Linkin Park"),
            createInput("apple_music", "a1", "Numb (Live in Texas)", "Linkin Park")
        ];

        const { items, logs } = deduplicateVariants(variants);

        // They should remain as 2 distinct clusters because of the -0.2 variant penalty
        expect(items.length).toBe(2);
        expect(items[0].variants.length).toBe(1);
        expect(items[1].variants.length).toBe(1);

        // Should log a TENTATIVE match because the title/artist is identical but tags conflict
        expect(logs.length).toBe(1);
        expect(logs[0].decision).toBe("TENTATIVE");
    });

    test("Prioritizes Spotify cover URLs over YouTube during cluster merge", () => {
        const variants = [
            createInput("youtube", "y1", "Numb", "Linkin Park", "http://yt-cover.jpg"),
            createInput("spotify", "s1", "Numb", "Linkin Park", "http://spotify-cover.jpg"),
            createInput("yandex", "ya1", "Numb", "Linkin Park", "http://yandex-cover.jpg"),
        ];

        const { items } = deduplicateVariants(variants);

        // 1 cluster, but the top level coverUrl must be Spotify's
        expect(items.length).toBe(1);
        expect(items[0].coverUrl).toBe("http://spotify-cover.jpg");
    });
});
