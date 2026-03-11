import { prisma } from "../lib/prisma";
import { getChartsReleases, getOutsideHomeNewFeed } from "../lib/services/discoveryService";
import {
    detectMissingRuMode,
    getMissingRuReleases,
    normalizeMissingRuQuery,
} from "../lib/services/missingRuService";

jest.mock("../lib/prisma", () => ({
    prisma: {
        missingInMarket: { findMany: jest.fn() },
        releaseItem: { findMany: jest.fn() },
        availabilityCache: { findMany: jest.fn() },
    },
}));

jest.mock("../lib/services/discoveryService", () => ({
    getChartsReleases: jest.fn(),
    getOutsideHomeNewFeed: jest.fn(),
}));

jest.mock("../lib/config/runtimeEnv", () => ({
    getEnabledCatalogProviders: jest.fn(() => ["spotify", "youtube", "apple_music", "yandex"]),
    getEnabledCatalogSourcesQueryValue: jest.fn(() => "spotify,youtube_music,apple_music,yandex_music"),
}));

type PrismaMock = {
    missingInMarket: { findMany: jest.Mock };
    releaseItem: { findMany: jest.Mock };
    availabilityCache: { findMany: jest.Mock };
};

const prismaMock = prisma as unknown as PrismaMock;
const getChartsReleasesMock = getChartsReleases as jest.MockedFunction<typeof getChartsReleases>;
const getOutsideHomeNewFeedMock = getOutsideHomeNewFeed as jest.MockedFunction<typeof getOutsideHomeNewFeed>;

function makeReleaseVariant(provider: "spotify" | "apple_music" | "youtube" | "yandex", id: string) {
    return {
        sourceProvider: provider,
        sourceId: id,
        provider,
        providerId: id,
        isPlayable: true,
    };
}

function makeReleaseRow(
    id: string,
    artist: string,
    releaseDate: string,
    provider: "spotify" | "apple_music" | "youtube" | "yandex" = "spotify"
) {
    return {
        id,
        title: `Title ${id}`,
        artist,
        coverUrl: null,
        release: new Date(releaseDate),
        createdAt: new Date(releaseDate),
        variants: [makeReleaseVariant(provider, `${provider}-${id}`)],
    };
}

function makeMissingRow(
    id: string,
    artist: string,
    releaseDate: string,
    score = 0.9,
    provider: "spotify" | "apple_music" | "youtube" | "yandex" = "spotify"
) {
    return {
        score,
        releaseItem: makeReleaseRow(id, artist, releaseDate, provider),
    };
}

function makeConfirmedMissingRows(providerId: string, provider: "spotify" | "apple_music" | "youtube" | "yandex" = "spotify") {
    const reasonPrefix = provider === "spotify"
        ? "SPOTIFY"
        : provider === "apple_music"
            ? "APPLE"
            : provider === "youtube"
                ? "YOUTUBE"
                : "YANDEX";

    return [
        { provider, providerId, market: "RU", status: "UNAVAILABLE", source: "network", reason: `${reasonPrefix}_CONFIRMED_RU` },
        { provider, providerId, market: "US", status: "AVAILABLE", source: "network", reason: `${reasonPrefix}_CONFIRMED_US` },
        { provider, providerId, market: "GB", status: "AVAILABLE", source: "network", reason: `${reasonPrefix}_CONFIRMED_GB` },
        { provider, providerId, market: "DE", status: "AVAILABLE", source: "network", reason: `${reasonPrefix}_CONFIRMED_DE` },
    ];
}

describe("missing RU service", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        prismaMock.availabilityCache.findMany.mockResolvedValue([]);
        getChartsReleasesMock.mockResolvedValue([]);
        getOutsideHomeNewFeedMock.mockResolvedValue({ cursor: undefined, results: [] });
    });

    describe("query normalization", () => {
        test("normalizes popularity/date/limit and falls back compareMarkets", () => {
            const query = normalizeMissingRuQuery({
                popularityMin: "150",
                popularityMax: "-20",
                dateFrom: "01.03.2026",
                dateTo: "2026-03-07",
                compareMarkets: "USA,123",
                limit: "500",
                offset: "-3",
            });

            expect(query.popularityMin).toBe(100);
            expect(query.popularityMax).toBe(0);
            expect(query.dateFrom?.toISOString().slice(0, 10)).toBe("2026-03-01");
            expect(query.dateTo?.toISOString().slice(0, 10)).toBe("2026-03-07");
            expect(query.compareMarkets).toEqual(["US", "GB", "DE"]);
            expect(query.limit).toBe(100);
            expect(query.offset).toBe(0);
        });

        test("ignores invalid numeric/date params safely", () => {
            const query = normalizeMissingRuQuery({
                popularityMin: "NaN",
                dateFrom: "not-a-date",
                dateTo: "31.31.2026",
            });

            expect(query.popularityMin).toBeUndefined();
            expect(query.dateFrom).toBeUndefined();
            expect(query.dateTo).toBeUndefined();
        });
    });

    describe("mode detection", () => {
        test("returns default for empty/default query", () => {
            const query = normalizeMissingRuQuery({});
            expect(detectMissingRuMode(query)).toBe("default");
        });

        test("returns search for changed compare markets", () => {
            const query = normalizeMissingRuQuery({ compareMarkets: "US,GB" });
            expect(detectMissingRuMode(query)).toBe("search");
        });

        test("returns search for non-default sorting", () => {
            const query = normalizeMissingRuQuery({ sortBy: "spotify" });
            expect(detectMissingRuMode(query)).toBe("search");
        });
    });

    describe("release loading behavior", () => {
        test("finds artist matches beyond first missing batch", async () => {
            prismaMock.missingInMarket.findMany.mockImplementation(async ({ skip }: { skip: number }) => {
                if (skip === 0) {
                    return [
                        makeMissingRow("other-1", "Another Artist", "2026-02-01"),
                        makeMissingRow("other-2", "Another Artist", "2026-02-02"),
                    ];
                }

                if (skip === 2) {
                    return [makeMissingRow("atlas-1", "Atlas Form", "2026-02-03")];
                }

                return [];
            });

            prismaMock.releaseItem.findMany.mockResolvedValue([]);
            prismaMock.availabilityCache.findMany.mockResolvedValue([
                ...makeConfirmedMissingRows("spotify-other-1"),
                ...makeConfirmedMissingRows("spotify-other-2"),
                ...makeConfirmedMissingRows("spotify-atlas-1"),
            ]);

            const query = normalizeMissingRuQuery({ artist: "atlas", limit: "20" });
            const result = await getMissingRuReleases(query);

            expect(result.mode).toBe("search");
            expect(result.items).toHaveLength(1);
            expect(result.items[0].artist).toBe("Atlas Form");
            expect(result.items[0].id).toBe("atlas-1");
            expect(result.items[0].evidenceSummary).toBe("confirmed");
        });

        test("default mode combines top/new/missing and projects top/new platform flags", async () => {
            prismaMock.missingInMarket.findMany.mockResolvedValue([
                makeMissingRow("missing-1", "Missing Artist", "2025-11-01", 0.95),
            ]);

            getChartsReleasesMock.mockResolvedValue([
                { id: "top-1" } as never,
            ]);

            getOutsideHomeNewFeedMock.mockResolvedValue({
                cursor: undefined,
                results: [{ id: "new-1" } as never],
            });

            prismaMock.releaseItem.findMany.mockResolvedValue([
                makeReleaseRow("top-1", "Top Artist", "2025-10-01"),
                makeReleaseRow("new-1", "New Artist", "2026-03-01"),
            ]);
            prismaMock.availabilityCache.findMany.mockResolvedValue([
                ...makeConfirmedMissingRows("spotify-missing-1"),
                ...makeConfirmedMissingRows("spotify-top-1"),
                ...makeConfirmedMissingRows("spotify-new-1"),
            ]);

            const query = normalizeMissingRuQuery({});
            const result = await getMissingRuReleases(query);

            expect(result.mode).toBe("default");
            expect(result.items.length).toBeGreaterThanOrEqual(3);
            expect(result.items[0].id).toBe("top-1");
            expect(result.items.some((item) => item.id === "new-1")).toBe(true);
            expect(result.items.some((item) => item.id === "missing-1")).toBe(true);

            const top = result.items.find((item) => item.id === "top-1");
            const newest = result.items.find((item) => item.id === "new-1");

            expect(top?.platforms.spotify.isTop).toBe(true);
            expect(newest?.platforms.spotify.isNew).toBe(true);
            expect(result.evidenceMode).toBe("confirmed");
        });

        test("falls back to releaseItem source when MissingInMarket is empty", async () => {
            prismaMock.missingInMarket.findMany.mockResolvedValue([]);
            prismaMock.releaseItem.findMany.mockImplementation(async ({ skip }: { skip: number }) => {
                if (skip === 0) {
                    return [makeReleaseRow("fallback-1", "Fallback Artist", "2026-02-15")];
                }

                return [];
            });
            prismaMock.availabilityCache.findMany.mockResolvedValue([
                ...makeConfirmedMissingRows("spotify-fallback-1"),
            ]);

            const query = normalizeMissingRuQuery({ artist: "fallback", limit: "20" });
            const result = await getMissingRuReleases(query);

            expect(result.mode).toBe("search");
            expect(result.items).toHaveLength(1);
            expect(result.items[0].id).toBe("fallback-1");
            expect(result.items[0].evidenceSummary).toBe("confirmed");
        });

        test("matches transliterated cyrillic artist filter against latin artist values", async () => {
            prismaMock.missingInMarket.findMany.mockResolvedValue([]);
            prismaMock.releaseItem.findMany.mockImplementation(async ({ skip }: { skip: number }) => {
                if (skip === 0) {
                    return [makeReleaseRow("latin-form-1", "latin_form", "2026-02-15")];
                }
                return [];
            });
            prismaMock.availabilityCache.findMany.mockResolvedValue([
                ...makeConfirmedMissingRows("spotify-latin-form-1"),
            ]);

            const query = normalizeMissingRuQuery({ artist: "\u043b\u0430\u0442\u0438\u043d \u0444\u043e\u0440\u043c", limit: "20" });
            const result = await getMissingRuReleases(query);

            expect(result.mode).toBe("search");
            expect(result.items).toHaveLength(1);
            expect(result.items[0].artist.toLowerCase()).toContain("latin_form");
        });

        test("matches typoed cyrillic artist filter via fuzzy transliteration", async () => {
            prismaMock.missingInMarket.findMany.mockResolvedValue([]);
            prismaMock.releaseItem.findMany.mockImplementation(async ({ skip }: { skip: number }) => {
                if (skip === 0) {
                    return [makeReleaseRow("vector-tone-1", "vector tone", "2026-02-15")];
                }
                return [];
            });
            prismaMock.availabilityCache.findMany.mockResolvedValue([
                ...makeConfirmedMissingRows("spotify-vector-tone-1"),
            ]);

            const query = normalizeMissingRuQuery({ artist: "\u0432\u0435\u043a\u0442\u043e\u0440 \u0442\u043e\u043d\u0435", limit: "20" });
            const result = await getMissingRuReleases(query);

            expect(result.mode).toBe("search");
            expect(result.items).toHaveLength(1);
            expect(result.items[0].artist.toLowerCase()).toContain("vector tone");
        });

        test("returns the same IDs for latin and cyrillic artist equivalents", async () => {
            prismaMock.missingInMarket.findMany.mockResolvedValue([]);
            prismaMock.releaseItem.findMany.mockImplementation(async ({ skip }: { skip: number }) => {
                if (skip === 0) {
                    return [
                        makeReleaseRow("latin-form-1", "latin_form", "2026-02-15"),
                        makeReleaseRow("latin-form-2", "latin_form", "2026-02-16"),
                        makeReleaseRow("latin-form-3", "latin_form", "2026-02-17"),
                    ];
                }
                return [];
            });
            prismaMock.availabilityCache.findMany.mockResolvedValue([
                ...makeConfirmedMissingRows("spotify-latin-form-1"),
                ...makeConfirmedMissingRows("spotify-latin-form-2"),
                ...makeConfirmedMissingRows("spotify-latin-form-3"),
            ]);

            const latinQuery = normalizeMissingRuQuery({ artist: "latin_form", limit: "20" });
            const cyrillicQuery = normalizeMissingRuQuery({ artist: "\u043b\u0430\u0442\u0438\u043d \u0444\u043e\u0440\u043c", limit: "20" });

            const latinResult = await getMissingRuReleases(latinQuery);
            const cyrillicResult = await getMissingRuReleases(cyrillicQuery);
            const latinIds = latinResult.items.map((item) => item.id);
            const cyrillicIds = cyrillicResult.items.map((item) => item.id);

            expect(latinResult.items).toHaveLength(3);
            expect(cyrillicResult.items).toHaveLength(3);
            expect(latinIds).toEqual(cyrillicIds);
            expect(latinIds).toEqual([
                "latin-form-3",
                "latin-form-2",
                "latin-form-1",
            ]);
        });

        test("uses policy fallback when confirmed availability is absent", async () => {
            prismaMock.missingInMarket.findMany.mockImplementation(async ({ skip }: { skip: number }) => {
                if (skip === 0) {
                    return [makeMissingRow("policy-1", "Policy Artist", "2026-02-03", 0.9, "spotify")];
                }
                return [];
            });
            prismaMock.releaseItem.findMany.mockResolvedValue([]);
            prismaMock.availabilityCache.findMany.mockResolvedValue([]);

            const query = normalizeMissingRuQuery({ artist: "policy artist", limit: "20" });
            const result = await getMissingRuReleases(query);

            expect(result.items).toHaveLength(1);
            expect(result.items[0].evidenceSummary).toBe("policy");
            expect(result.items[0].platforms.spotify.evidence).toBe("policy");
            expect(result.evidenceMode).toBe("policy");
        });

        test("does not mark platform as missing when RU availability is UNKNOWN", async () => {
            prismaMock.missingInMarket.findMany.mockResolvedValue([
                makeMissingRow("unknown-1", "Unknown Artist", "2026-02-03", 0.9, "yandex"),
            ]);
            prismaMock.releaseItem.findMany.mockResolvedValue([]);
            prismaMock.availabilityCache.findMany.mockResolvedValue([
                { provider: "yandex", providerId: "yandex-unknown-1", market: "RU", status: "UNKNOWN", source: "cache", reason: "CHECK_DISABLED" },
                { provider: "yandex", providerId: "yandex-unknown-1", market: "US", status: "AVAILABLE", source: "network", reason: "YANDEX_NETWORK_AVAILABLE" },
                { provider: "yandex", providerId: "yandex-unknown-1", market: "GB", status: "AVAILABLE", source: "network", reason: "YANDEX_NETWORK_AVAILABLE" },
                { provider: "yandex", providerId: "yandex-unknown-1", market: "DE", status: "AVAILABLE", source: "network", reason: "YANDEX_NETWORK_AVAILABLE" },
            ]);

            const query = normalizeMissingRuQuery({});
            const result = await getMissingRuReleases(query);

            expect(result.items).toHaveLength(0);
        });

        test("marks yandex home gap as missing when youtube is present in compare markets", async () => {
            prismaMock.missingInMarket.findMany.mockResolvedValue([
                makeMissingRow("ya-gap-1", "Lumen Shift", "2026-02-03", 0.9, "youtube"),
            ]);
            prismaMock.releaseItem.findMany.mockResolvedValue([]);
            prismaMock.availabilityCache.findMany.mockResolvedValue([
                { provider: "youtube", providerId: "youtube-ya-gap-1", market: "RU", status: "AVAILABLE", source: "network", reason: "YOUTUBE_REGION_ALLOWED" },
                { provider: "youtube", providerId: "youtube-ya-gap-1", market: "US", status: "AVAILABLE", source: "network", reason: "YOUTUBE_REGION_ALLOWED" },
                { provider: "youtube", providerId: "youtube-ya-gap-1", market: "GB", status: "AVAILABLE", source: "network", reason: "YOUTUBE_REGION_ALLOWED" },
                { provider: "youtube", providerId: "youtube-ya-gap-1", market: "DE", status: "AVAILABLE", source: "network", reason: "YOUTUBE_REGION_ALLOWED" },
            ]);

            const query = normalizeMissingRuQuery({ artist: "\u043b\u044e\u043c\u0435\u043d \u0448\u0438\u0444\u0442", limit: "20" });
            const result = await getMissingRuReleases(query);

            expect(result.items).toHaveLength(1);
            expect(result.items[0].missing_platforms).toContain("yandex_music");
            expect(result.items[0].platforms.yandex_music.evidence).toBe("policy");
        });

        test("ignores synthetic youtube availability rows", async () => {
            prismaMock.missingInMarket.findMany.mockResolvedValue([
                makeMissingRow("yt-1", "Grid Echo", "2026-02-03", 0.9, "youtube"),
            ]);
            prismaMock.releaseItem.findMany.mockResolvedValue([]);
            prismaMock.availabilityCache.findMany.mockResolvedValue([
                { provider: "youtube", providerId: "youtube-yt-1", market: "RU", status: "UNAVAILABLE", source: "network", reason: null },
                { provider: "youtube", providerId: "youtube-yt-1", market: "US", status: "AVAILABLE", source: "network", reason: null },
                { provider: "youtube", providerId: "youtube-yt-1", market: "GB", status: "AVAILABLE", source: "network", reason: null },
                { provider: "youtube", providerId: "youtube-yt-1", market: "DE", status: "AVAILABLE", source: "network", reason: null },
            ]);

            const query = normalizeMissingRuQuery({ artist: "grid echo", limit: "20" });
            const result = await getMissingRuReleases(query);

            expect(result.items).toHaveLength(0);
        });

        test("default mode ranks confirmed above policy when score is equal", async () => {
            prismaMock.missingInMarket.findMany.mockResolvedValue([
                makeMissingRow("policy-1", "Policy Artist", "2026-02-03", 0.9, "spotify"),
                makeMissingRow("confirmed-1", "Confirmed Artist", "2026-02-03", 0.9, "spotify"),
            ]);
            prismaMock.releaseItem.findMany.mockResolvedValue([]);
            prismaMock.availabilityCache.findMany.mockResolvedValue([
                ...makeConfirmedMissingRows("spotify-confirmed-1", "spotify"),
            ]);

            const query = normalizeMissingRuQuery({});
            const result = await getMissingRuReleases(query);
            const confirmedIndex = result.items.findIndex((item) => item.id === "confirmed-1");
            const policyIndex = result.items.findIndex((item) => item.id === "policy-1");

            expect(confirmedIndex).toBeGreaterThanOrEqual(0);
            expect(policyIndex).toBeGreaterThanOrEqual(0);
            expect(confirmedIndex).toBeLessThan(policyIndex);
        });
    });
});
