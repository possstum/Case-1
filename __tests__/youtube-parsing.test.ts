import {
    buildTrackArtistFromSnippet,
    extractFeaturedArtistsFromTitle,
    isLikelyReleaseTrackItem,
    YoutubeSearchItem,
} from "../lib/integrations/youtube";

function makeTrackItem(title: string, channelTitle: string): YoutubeSearchItem {
    return {
        id: { videoId: "video-id" },
        snippet: {
            title,
            channelTitle,
        },
    };
}

describe("youtube integration parsing", () => {
    test("extractFeaturedArtistsFromTitle parses feature artists from title", () => {
        const featured = extractFeaturedArtistsFromTitle("Track Name (feat. Artist B & Artist C)");
        expect(featured).toEqual(["Artist B", "Artist C"]);
    });

    test("buildTrackArtistFromSnippet appends featured artists for better fit visibility", () => {
        const artist = buildTrackArtistFromSnippet("Artist A - Topic", "Track Name ft. Artist B, Artist C");
        expect(artist).toBe("Artist A ft Artist B, Artist C");
    });

    test("buildTrackArtistFromSnippet does not duplicate primary artist in features", () => {
        const artist = buildTrackArtistFromSnippet("Artist A - Topic", "Track Name (feat. Artist A)");
        expect(artist).toBe("Artist A");
    });

    test("isLikelyReleaseTrackItem prefers topic channel tracks", () => {
        const item = makeTrackItem("Track Name", "Artist A - Topic");
        expect(isLikelyReleaseTrackItem(item)).toBe(true);
    });

    test("isLikelyReleaseTrackItem filters out non-release official videos", () => {
        const item = makeTrackItem("Track Name (Official Music Video)", "Artist A");
        expect(isLikelyReleaseTrackItem(item)).toBe(false);
    });
});
