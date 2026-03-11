const redisMock = {
    get: jest.fn(),
    setex: jest.fn(),
    incrby: jest.fn(),
    expire: jest.fn(),
    set: jest.fn(),
};

jest.mock("../lib/redis", () => ({
    redis: redisMock,
}));

jest.mock("../lib/config/runtimeEnv", () => ({
    getYouTubeApiKey: jest.fn(() => "yt-test-key"),
}));

jest.mock("../lib/prisma", () => ({
    prisma: {
        releaseSourceVariant: {
            findMany: jest.fn(async () => []),
        },
    },
}));

jest.mock("../lib/observability/logger", () => ({
    logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
        metric: jest.fn(),
    },
}));

import { searchYouTubeVideos } from "../lib/integrations/youtube";

describe("youtube market-aware search params", () => {
    const fetchMock = jest.fn();

    beforeEach(() => {
        jest.clearAllMocks();
        redisMock.get.mockResolvedValue(null);
        redisMock.setex.mockResolvedValue("OK");
        redisMock.incrby.mockResolvedValue(100);
        redisMock.expire.mockResolvedValue(1);
        redisMock.set.mockResolvedValue("OK");

        Object.defineProperty(global, "fetch", {
            value: fetchMock,
            writable: true,
        });
    });

    test("passes regionCode and relevanceLanguage to youtube search endpoint", async () => {
        fetchMock
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    items: [
                        {
                            id: { videoId: "video-1" },
                            snippet: {
                                title: "Track One",
                                channelTitle: "Artist One - Topic",
                                thumbnails: { default: { url: "https://img/1" } },
                            },
                        },
                    ],
                }),
            })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    items: [
                        {
                            id: { videoId: "video-2" },
                            snippet: {
                                title: "Track Two",
                                channelTitle: "Artist One - Topic",
                                thumbnails: { default: { url: "https://img/2" } },
                            },
                        },
                    ],
                }),
            })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    items: [
                        {
                            id: "video-1",
                            contentDetails: { duration: "PT3M30S" },
                        },
                    ],
                }),
            });

        await searchYouTubeVideos({
            query: "artist one track one",
            limit: 1,
            types: ["track"],
            homeMarket: "RU",
            compareMarkets: ["US", "GB", "DE"],
            regionCode: "DE",
            relevanceLanguage: "de",
        });

        const searchRequests = fetchMock.mock.calls
            .map(([url]) => String(url))
            .filter((url) => url.includes("/youtube/v3/search"));

        expect(searchRequests.length).toBeGreaterThan(0);
        for (const requestUrl of searchRequests) {
            const parsed = new URL(requestUrl);
            expect(parsed.searchParams.get("regionCode")).toBe("DE");
            expect(parsed.searchParams.get("relevanceLanguage")).toBe("de");
        }
    });
});
