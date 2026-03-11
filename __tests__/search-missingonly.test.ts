import { webcrypto } from "node:crypto";
import { NextResponse } from "next/server";
import { getServerSession } from "../lib/auth";
import { checkRateLimit, getIpIdentifier, rateLimitResponse } from "../lib/rateLimit";
import { performSearch } from "../lib/services/searchService";
import { getMissingRuReleases, MissingPlatform, MissingRuRelease, MissingRuResponse } from "../lib/services/missingRuService";
import { expandQueryVariants, normalizeText } from "../lib/search/text";
import { GET } from "../app/api/search/route";

if (!globalThis.crypto) {
    Object.defineProperty(globalThis, "crypto", {
        value: webcrypto,
    });
}

jest.mock("../lib/auth", () => ({
    getServerSession: jest.fn(),
}));

jest.mock("../lib/rateLimit", () => ({
    checkRateLimit: jest.fn(),
    getIpIdentifier: jest.fn(),
    rateLimitResponse: jest.fn(() =>
        NextResponse.json(
            {
                error: "Too Many Requests",
                message: "You have exceeded your request limit. Please try again later.",
                code: "RATE_LIMITED",
            },
            { status: 429, headers: { "Retry-After": "10" } }
        )
    ),
}));

jest.mock("../lib/services/searchService", () => ({
    performSearch: jest.fn(),
}));

jest.mock("../lib/config/runtimeEnv", () => ({
    getEnabledCatalogProviders: jest.fn(() => ["spotify", "youtube", "apple_music", "yandex"]),
    getEnabledCatalogSourcesQueryValue: jest.fn(() => "spotify,youtube_music,apple_music,yandex_music"),
}));

jest.mock("../lib/services/missingRuService", () => {
    const actual = jest.requireActual("../lib/services/missingRuService");
    return {
        ...actual,
        getMissingRuReleases: jest.fn(),
    };
});

const getServerSessionMock = getServerSession as jest.MockedFunction<typeof getServerSession>;
const checkRateLimitMock = checkRateLimit as jest.MockedFunction<typeof checkRateLimit>;
const getIpIdentifierMock = getIpIdentifier as jest.MockedFunction<typeof getIpIdentifier>;
const rateLimitResponseMock = rateLimitResponse as jest.MockedFunction<typeof rateLimitResponse>;
const performSearchMock = performSearch as jest.MockedFunction<typeof performSearch>;
const getMissingRuReleasesMock = getMissingRuReleases as jest.MockedFunction<typeof getMissingRuReleases>;

const ALL_PLATFORMS: MissingPlatform[] = ["spotify", "youtube_music", "apple_music", "yandex_music"];

function makePlatformSnapshot(overrides: Partial<MissingRuRelease["platforms"]["spotify"]> = {}): MissingRuRelease["platforms"]["spotify"] {
    return {
        available: true,
        available_in_ru: true,
        available_in_compare: true,
        score: 80,
        isTop: false,
        isNew: false,
        evidence: "confirmed",
        evidenceReason: "CONFIRMED",
        ...overrides,
    };
}

function makeMissingRelease(input: {
    id: string;
    artist: string;
    title: string;
    missingPlatforms: MissingPlatform[];
    releaseDate?: string;
}): MissingRuRelease {
    const platforms: MissingRuRelease["platforms"] = {
        spotify: makePlatformSnapshot(),
        youtube_music: makePlatformSnapshot(),
        apple_music: makePlatformSnapshot(),
        yandex_music: makePlatformSnapshot(),
    };

    for (const platform of ALL_PLATFORMS) {
        if (input.missingPlatforms.includes(platform)) {
            platforms[platform] = makePlatformSnapshot({
                available_in_ru: false,
                available_in_compare: true,
                evidenceReason: `${platform.toUpperCase()}_MISSING_RU`,
            });
        }
    }

    return {
        id: input.id,
        artist: input.artist,
        title: input.title,
        release_date: input.releaseDate ?? "2026-03-01",
        cover: null,
        genres: ["synthetic"],
        platforms,
        missing_platforms: input.missingPlatforms,
        total_score: 88,
        is_top: false,
        is_new: true,
        evidenceSummary: "confirmed",
        explain: {
            totalScore: 88,
            scoreByPlatform: {
                spotify: platforms.spotify.score,
                youtube_music: platforms.youtube_music.score,
                apple_music: platforms.apple_music.score,
                yandex_music: platforms.yandex_music.score,
            },
            features: {
                freshness: 0.9,
                platformsCount: 4,
                missingPlatformsCount: input.missingPlatforms.length,
                compareAvailabilityRatio: 1,
                missingSignal: 0.8,
                trendScore: 0.7,
            },
            weightBreakdown: {
                spotify: 0.35,
                youtube: 0.25,
                apple: 0.25,
                yandex: 0.15,
            },
        },
    };
}

function makeMissingResponse(
    items: MissingRuRelease[],
    options: Partial<Pick<MissingRuResponse, "total" | "limit" | "offset" | "has_more" | "source">> = {}
): MissingRuResponse {
    const offset = options.offset ?? 0;
    const limit = options.limit ?? 20;
    const total = options.total ?? items.length;
    const hasMore = options.has_more ?? (offset + limit < total);

    return {
        mode: "search",
        evidenceMode: "confirmed",
        source: options.source,
        items,
        meta: {
            total,
            offset,
            limit,
            totalConfirmed: total,
            totalPolicy: 0,
            totalAll: total,
            policyConfidenceBreakdown: {
                HIGH: 0,
                MEDIUM: 0,
            },
        },
        releases: items,
        total,
        limit,
        offset,
        has_more: hasMore,
    };
}

async function callSearch(params: Record<string, string>): Promise<Record<string, unknown>> {
    const url = new URL("http://localhost/api/search");
    for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
    }

    const response = await GET(new Request(url.toString()));
    return await response.json() as Record<string, unknown>;
}

describe("/api/search missingOnly=true", () => {
    beforeEach(() => {
        jest.clearAllMocks();

        getServerSessionMock.mockResolvedValue(null);
        checkRateLimitMock.mockResolvedValue(true);
        getIpIdentifierMock.mockReturnValue("127.0.0.1");
        rateLimitResponseMock.mockImplementation(() =>
            NextResponse.json(
                {
                    error: "Too Many Requests",
                    message: "You have exceeded your request limit. Please try again later.",
                    code: "RATE_LIMITED",
                },
                { status: 429, headers: { "Retry-After": "10" } }
            )
        );
        performSearchMock.mockResolvedValue({
            success: true,
            requestId: "fallback",
            query: {
                q: "fallback",
                entityType: "track",
                homeMarket: "RU",
                compareMarkets: ["US", "GB", "DE"],
                missingOnly: false,
                limit: 10,
                offset: 0,
            },
            results: [],
            table: {
                providers: [],
                items: [],
            },
        });
    });

    test("A) returns >0 for fixtures with strict missing entries", async () => {
        const fixtures = [
            makeMissingRelease({
                id: "mx-1",
                artist: "vector tone",
                title: "signal one",
                missingPlatforms: ["spotify"],
            }),
            makeMissingRelease({
                id: "mx-2",
                artist: "vector tone",
                title: "signal two",
                missingPlatforms: ["apple_music"],
            }),
        ];
        getMissingRuReleasesMock.mockResolvedValue(makeMissingResponse(fixtures));

        const response = await callSearch({
            q: "vector",
            missingOnly: "true",
            homeMarket: "RU",
            compareMarkets: "US,GB,DE",
            limit: "20",
            offset: "0",
        });

        expect(response.success).toBe(true);
        expect((response.results as Array<unknown>)?.length).toBeGreaterThan(0);
        expect(performSearchMock).not.toHaveBeenCalled();
    });

    test("B) does not return items with empty missing_platforms", async () => {
        const strictFixture = makeMissingRelease({
            id: "strict-1",
            artist: "atlas form",
            title: "strict signal",
            missingPlatforms: ["spotify"],
        });
        const nonStrictFixture = makeMissingRelease({
            id: "non-strict-1",
            artist: "atlas form",
            title: "unexpected empty missing",
            missingPlatforms: [],
        });

        getMissingRuReleasesMock.mockResolvedValue(
            makeMissingResponse([strictFixture, nonStrictFixture], { total: 2, limit: 20, offset: 0 })
        );

        const response = await callSearch({
            q: "atlas",
            missingOnly: "true",
            homeMarket: "RU",
            compareMarkets: "US,GB,DE",
            limit: "20",
            offset: "0",
        });

        const ids = (response.results as Array<{ id: string }>).map((item) => item.id);
        expect(ids).toEqual(["strict-1"]);
        expect((response.table as { items: Array<{ releaseItemId: string }> }).items.map((item) => item.releaseItemId)).toEqual(["strict-1"]);
    });

    test("C) latin/cyrillic semantic equivalents return same IDs (smoke parity)", async () => {
        const parityFixtures = [
            makeMissingRelease({
                id: "planeta-1",
                artist: "planeta",
                title: "signal alpha",
                missingPlatforms: ["spotify"],
            }),
            makeMissingRelease({
                id: "planeta-2",
                artist: "planeta",
                title: "signal beta",
                missingPlatforms: ["spotify"],
            }),
            makeMissingRelease({
                id: "planeta-3",
                artist: "planeta",
                title: "signal gamma",
                missingPlatforms: ["spotify"],
            }),
        ];

        getMissingRuReleasesMock.mockImplementation(async (query) => {
            const artist = query.artist ?? "";
            const variants = new Set(
                expandQueryVariants(artist, { maxVariants: 24 }).map((value) => normalizeText(value))
            );
            const matchesPlaneta = variants.has("planeta") || variants.has("\u043f\u043b\u0430\u043d\u0435\u0442\u0430");
            const items = matchesPlaneta ? parityFixtures : [];

            return makeMissingResponse(items, { total: items.length, offset: query.offset, limit: query.limit });
        });

        const latin = await callSearch({
            q: "planeta",
            missingOnly: "true",
            homeMarket: "RU",
            compareMarkets: "US,GB,DE",
            limit: "20",
            offset: "0",
        });
        const cyrillic = await callSearch({
            q: "\u043f\u043b\u0430\u043d\u0435\u0442\u0430",
            missingOnly: "true",
            homeMarket: "RU",
            compareMarkets: "US,GB,DE",
            limit: "20",
            offset: "0",
        });

        const latinIds = (latin.results as Array<{ id: string }>).map((item) => item.id);
        const cyrillicIds = (cyrillic.results as Array<{ id: string }>).map((item) => item.id);

        expect((latin.results as Array<unknown>).length).toBe(3);
        expect((cyrillic.results as Array<unknown>).length).toBe(3);
        expect(cyrillicIds).toEqual(latinIds);

        // Console output is used as deterministic smoke report in command logs.
        // eslint-disable-next-line no-console
        console.log("SMOKE_LATIN", JSON.stringify({ returnedCount: latinIds.length, ids: latinIds.slice(0, 3) }));
        // eslint-disable-next-line no-console
        console.log("SMOKE_CYRILLIC", JSON.stringify({ returnedCount: cyrillicIds.length, ids: cyrillicIds.slice(0, 3) }));
    });

    test("D) exposes index source diagnostics when missing-only results are served from index", async () => {
        const fixtures = [
            makeMissingRelease({
                id: "idx-1",
                artist: "index artist",
                title: "index track",
                missingPlatforms: ["youtube_music"],
            }),
        ];

        getMissingRuReleasesMock.mockResolvedValue(
            makeMissingResponse(fixtures, { source: "index" })
        );

        const response = await callSearch({
            q: "index",
            sources: "youtube_music,yandex_music",
            missingOnly: "true",
            homeMarket: "RU",
            compareMarkets: "US,GB,DE",
            limit: "20",
            offset: "0",
        });

        const meta = response.meta as {
            source?: string;
            indexItemsCount?: number;
            providerDiagnostics?: Record<string, { dataSource?: string; resultCountRaw?: number }>;
        };
        expect(meta.source).toBe("index");
        expect(meta.indexItemsCount).toBe(1);
        expect(meta.providerDiagnostics?.youtube?.dataSource).toBe("index");
        expect(meta.providerDiagnostics?.youtube?.resultCountRaw).toBeGreaterThan(0);

        const youtubeCell = (response.table as {
            items: Array<{
                providers: { youtube?: { source?: string; status?: string } };
            }>;
        }).items[0]?.providers.youtube;
        expect(youtubeCell?.source).toBe("index");
        expect(youtubeCell?.status).toBe("MISSING");
    });

    test("E) includePolicy=true returns superset and diagnostics carry evidence breakdown", async () => {
        const confirmedFixture = makeMissingRelease({
            id: "cf-1",
            artist: "confirmed artist",
            title: "confirmed track",
            missingPlatforms: ["youtube_music"],
        });
        const policyFixture = makeMissingRelease({
            id: "pl-1",
            artist: "policy artist",
            title: "policy track",
            missingPlatforms: ["youtube_music"],
        });
        policyFixture.evidenceSummary = "policy";
        policyFixture.platforms.youtube_music.evidence = "policy";
        policyFixture.platforms.youtube_music.evidenceReason = "FOUND_IN_COMPARE_SEARCH";

        getMissingRuReleasesMock.mockImplementation(async (query) => {
            const items = query.includePolicy
                ? [confirmedFixture, policyFixture]
                : [confirmedFixture];
            return makeMissingResponse(items, { total: items.length, offset: query.offset, limit: query.limit });
        });

        const confirmedOnly = await callSearch({
            q: "artist",
            missingOnly: "true",
            includePolicy: "false",
            homeMarket: "RU",
            compareMarkets: "US,GB,DE",
            limit: "20",
            offset: "0",
        });
        const withPolicy = await callSearch({
            q: "artist",
            missingOnly: "true",
            includePolicy: "true",
            homeMarket: "RU",
            compareMarkets: "US,GB,DE",
            limit: "20",
            offset: "0",
        });

        expect((withPolicy.results as Array<unknown>).length).toBeGreaterThan(
            (confirmedOnly.results as Array<unknown>).length
        );
        const providerDiagnostics = (withPolicy.meta as {
            providerDiagnostics?: Record<string, { evidenceBreakdown?: { confirmed: number; policy: number; all: number } }>;
        }).providerDiagnostics;
        expect(providerDiagnostics?.youtube?.evidenceBreakdown).toEqual({
            confirmed: 1,
            policy: 1,
            all: 2,
        });
    });
});
