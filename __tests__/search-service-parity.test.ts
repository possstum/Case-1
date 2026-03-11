import { performSearch } from "../lib/services/searchService";
import { NormalizedReleaseVariant } from "../types/integration";
import { getCatalogAdapter, resolveCatalogSources } from "../lib/adapters/catalog";
import { redis } from "../lib/redis";
import { checkAvailabilityForVariant, summarizeAvailability } from "../lib/services/availabilityService";
import { logMergeDecisions, upsertReleaseItem } from "../lib/releaseStore";
import { enqueueMissingDiff, enqueueStreamResolveWarmup } from "../lib/services/queueService";
import { getEnabledCatalogProviders } from "../lib/config/runtimeEnv";

jest.mock("../lib/adapters/catalog", () => ({
    resolveCatalogSources: jest.fn(),
    getCatalogAdapter: jest.fn(),
}));

jest.mock("../lib/redis", () => ({
    redis: {
        get: jest.fn(),
        setex: jest.fn(),
    },
}));

jest.mock("../lib/services/availabilityService", () => ({
    checkAvailabilityForVariant: jest.fn(),
    summarizeAvailability: jest.fn(),
}));

jest.mock("../lib/releaseStore", () => ({
    upsertReleaseItem: jest.fn(),
    logMergeDecisions: jest.fn(),
}));

jest.mock("../lib/services/queueService", () => ({
    enqueueMissingDiff: jest.fn(),
    enqueueStreamResolveWarmup: jest.fn(),
}));

jest.mock("../lib/config/runtimeEnv", () => ({
    getEnabledCatalogProviders: jest.fn(),
}));

function makeVariant(
    id: string,
    artist: string,
    title: string,
    options?: {
        provider?: "spotify" | "youtube" | "apple_music" | "yandex";
        searchMeta?: NormalizedReleaseVariant["searchMeta"];
    }
): NormalizedReleaseVariant {
    const provider = options?.provider ?? "spotify";
    return {
        sourceProvider: provider,
        sourceId: id,
        provider,
        providerId: id,
        url: `https://example.test/${id}`,
        externalUrl: `https://example.test/${id}`,
        embedUrl: null,
        previewUrl: "https://example.test/preview.mp3",
        previewKind: "DIRECT_URL",
        title,
        artist,
        coverUrl: null,
        releaseType: "track",
        isPlayable: true,
        searchMeta: options?.searchMeta,
    };
}

describe("search service translit parity", () => {
    beforeEach(() => {
        jest.clearAllMocks();

        (resolveCatalogSources as jest.Mock).mockReturnValue(["spotify"]);
        (getEnabledCatalogProviders as jest.Mock).mockReturnValue(["spotify"]);

        (redis.get as jest.Mock).mockResolvedValue(null);
        (redis.setex as jest.Mock).mockResolvedValue("OK");

        (checkAvailabilityForVariant as jest.Mock).mockResolvedValue({
            status: "AVAILABLE",
            checkedAt: "2026-03-10T00:00:00.000Z",
        });
        (summarizeAvailability as jest.Mock).mockReturnValue({
            homeStatus: "AVAILABLE",
            availableIn: ["RU", "US"],
            unavailableIn: [],
        });

        (upsertReleaseItem as jest.Mock).mockImplementation(async (item: { canonicalArtist: string; canonicalTitle: string }) =>
            `${item.canonicalArtist}:${item.canonicalTitle}`
        );
        (logMergeDecisions as jest.Mock).mockResolvedValue(undefined);
        (enqueueMissingDiff as jest.Mock).mockResolvedValue(undefined);
        (enqueueStreamResolveWarmup as jest.Mock).mockResolvedValue(undefined);
    });

    test("returns same IDs for latin and cyrillic equivalents", async () => {
        const fixtures = [
            makeVariant("sp-track-1", "planeta", "signal alpha"),
            makeVariant("sp-track-2", "planeta", "signal beta"),
            makeVariant("sp-track-3", "planeta", "signal gamma"),
        ];
        const adapterSearch = jest.fn(async (query: string) => {
            return query.toLowerCase().includes("planeta") ? fixtures : [];
        });
        (getCatalogAdapter as jest.Mock).mockReturnValue({
            search: adapterSearch,
        });

        const inputBase = {
            requestId: "req-search-parity",
            entityType: "track" as const,
            types: "track",
            sources: "spotify",
            homeMarket: "RU",
            compareMarkets: ["US", "GB", "DE"],
            missingOnly: false,
            limit: 10,
            offset: 0,
        };

        const latinResult = await performSearch({ ...inputBase, q: "planeta" });
        const cyrillicResult = await performSearch({ ...inputBase, q: "\u043f\u043b\u0430\u043d\u0435\u0442\u0430" });
        const latinIds = latinResult.results.map((item) => item.id);
        const cyrillicIds = cyrillicResult.results.map((item) => item.id);

        expect(latinResult.results).toHaveLength(3);
        expect(cyrillicResult.results).toHaveLength(3);
        expect(cyrillicIds).toEqual(latinIds);
        expect(latinIds).toEqual([
            "planeta:signal alpha",
            "planeta:signal beta",
            "planeta:signal gamma",
        ]);
    });

    test("exposes db fallback diagnostics for degraded youtube search", async () => {
        (resolveCatalogSources as jest.Mock).mockReturnValue(["youtube"]);
        (getEnabledCatalogProviders as jest.Mock).mockReturnValue(["youtube"]);

        const youtubeFallbackRows = [
            makeVariant("yt-fallback-1", "degraded artist", "fallback track", {
                provider: "youtube",
                searchMeta: {
                    dataSource: "db_fallback",
                    degradedReason: "YOUTUBE_QUOTA_EXCEEDED",
                },
            }),
        ];

        (getCatalogAdapter as jest.Mock).mockImplementation((provider: string) => ({
            search: jest.fn(async () => provider === "youtube" ? youtubeFallbackRows : []),
        }));

        const response = await performSearch({
            requestId: "req-youtube-fallback",
            q: "degraded artist",
            entityType: "track",
            types: "track",
            sources: "youtube",
            homeMarket: "RU",
            compareMarkets: ["US", "GB", "DE"],
            missingOnly: false,
            limit: 10,
            offset: 0,
        });

        expect(response.meta?.providerDiagnostics?.youtube?.dataSource).toBe("db_fallback");
        expect(response.meta?.providerDiagnostics?.youtube?.degradedReason).toBe("YOUTUBE_QUOTA_EXCEEDED");
        expect(response.meta?.providerDiagnostics?.youtube?.resultCountRaw).toBeGreaterThan(0);

        const youtubeCell = response.table.items[0]?.providers.youtube;
        expect(youtubeCell?.status).toBe("AVAILABLE");
        expect(youtubeCell?.source).toBe("db_fallback");
    });
});
