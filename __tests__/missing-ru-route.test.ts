import { webcrypto } from "node:crypto";
import { GET } from "../app/api/releases/missing-ru/route";
import { getMissingRuReleases, normalizeMissingRuQuery } from "../lib/services/missingRuService";
import type { MissingRuResponse } from "../lib/services/missingRuService";

jest.mock("../lib/services/missingRuService", () => ({
    normalizeMissingRuQuery: jest.fn(),
    getMissingRuReleases: jest.fn(),
}));

const normalizeMissingRuQueryMock = normalizeMissingRuQuery as jest.MockedFunction<typeof normalizeMissingRuQuery>;
const getMissingRuReleasesMock = getMissingRuReleases as jest.MockedFunction<typeof getMissingRuReleases>;

if (!globalThis.crypto) {
    Object.defineProperty(globalThis, "crypto", {
        value: webcrypto,
        configurable: true,
    });
}

function makeServiceResponse(mode: "default" | "search"): MissingRuResponse {
    const item = {
        id: "rel_001",
        artist: "Atlas Form",
        title: "Example",
        release_date: "2026-03-01",
        cover: null,
        genres: ["hip-hop"],
        platforms: {
            spotify: { available: true, available_in_ru: false, available_in_compare: true, score: 91, isTop: true, isNew: true, evidence: "confirmed" as const, evidenceReason: "SPOTIFY_CONFIRMED_RU" },
            youtube_music: { available: true, available_in_ru: false, available_in_compare: true, score: 70, isTop: false, isNew: true, evidence: "confirmed" as const, evidenceReason: "YOUTUBE_REGION_BLOCKED" },
            apple_music: { available: false, available_in_ru: false, available_in_compare: false, score: 0, isTop: false, isNew: false, evidence: "policy" as const, evidenceReason: "APPLE_MUSIC_POLICY_NOT_OPERATING_IN_RU" },
            yandex_music: { available: false, available_in_ru: true, available_in_compare: false, score: 0, isTop: false, isNew: false, evidence: "unknown" as const, evidenceReason: null },
        },
        missing_platforms: ["spotify", "youtube_music"] as Array<"spotify" | "youtube_music" | "apple_music" | "yandex_music">,
        total_score: 86,
        is_top: true,
        is_new: true,
        evidenceSummary: "mixed" as const,
        explain: {
            totalScore: 86,
            scoreByPlatform: {
                spotify: 91,
                youtube_music: 70,
                apple_music: 0,
                yandex_music: 0,
            },
            features: {
                freshness: 0.91,
                platformsCount: 2,
                missingPlatformsCount: 2,
                compareAvailabilityRatio: 1,
                missingSignal: 0.88,
                trendScore: 1,
            },
            weightBreakdown: {
                spotify: 0.35,
                youtube: 0.25,
                apple: 0.25,
                yandex: 0.15,
            },
        },
    };

    return {
        mode,
        evidenceMode: "mixed" as const,
        items: [item],
        meta: {
            total: 1,
            offset: 0,
            limit: 20,
            totalConfirmed: 1,
            totalPolicy: 0,
            totalAll: 1,
            policyConfidenceBreakdown: {
                HIGH: 0,
                MEDIUM: 0,
            },
        },
        releases: [item],
        total: 1,
        limit: 20,
        offset: 0,
        has_more: false,
    };
}

describe("GET /api/releases/missing-ru", () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test("returns default mode payload with new and legacy fields", async () => {
        normalizeMissingRuQueryMock.mockReturnValue({ homeMarket: "RU" } as never);
        getMissingRuReleasesMock.mockResolvedValue(makeServiceResponse("default"));

        const req = new Request("http://localhost/api/releases/missing-ru");
        const res = await GET(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(body.mode).toBe("default");
        expect(body.evidenceMode).toBe("mixed");
        expect(body.items).toHaveLength(1);
        expect(body.meta).toEqual({
            total: 1,
            offset: 0,
            limit: 20,
            totalConfirmed: 1,
            totalPolicy: 0,
            totalAll: 1,
            policyConfidenceBreakdown: {
                HIGH: 0,
                MEDIUM: 0,
            },
        });
        expect(body.items[0].platforms.spotify.evidence).toBe("confirmed");
        expect(body.items[0].platforms.spotify.evidenceReason).toBe("SPOTIFY_CONFIRMED_RU");
        expect(body.items[0].evidenceSummary).toBe("mixed");

        // Legacy compatibility
        expect(body.releases).toHaveLength(1);
        expect(body.total).toBe(1);
        expect(body.limit).toBe(20);
        expect(body.offset).toBe(0);
        expect(body.has_more).toBe(false);

        expect(normalizeMissingRuQueryMock).toHaveBeenCalledWith({});
        expect(getMissingRuReleasesMock).toHaveBeenCalledWith(
            { homeMarket: "RU" },
            { requestId: expect.any(String), includeDebug: false, liveSearchEnabled: false }
        );
    });

    test("returns search mode for URL filters", async () => {
        normalizeMissingRuQueryMock.mockReturnValue({ homeMarket: "RU", artist: "atlas" } as never);
        getMissingRuReleasesMock.mockResolvedValue(makeServiceResponse("search"));

        const req = new Request("http://localhost/api/releases/missing-ru?artist=atlas&limit=20");
        const res = await GET(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(body.mode).toBe("search");
        expect(body.evidenceMode).toBe("mixed");
        expect(body.items[0].artist).toBe("Atlas Form");
        expect(body.releases[0].artist).toBe("Atlas Form");
        expect(body.items[0].platforms.apple_music.evidence).toBe("policy");

        expect(normalizeMissingRuQueryMock).toHaveBeenCalledWith({ artist: "atlas", limit: "20" });
    });

    test("passes includeDebug=true when debug flag is requested", async () => {
        normalizeMissingRuQueryMock.mockReturnValue({ homeMarket: "RU", artist: "atlas" } as never);
        getMissingRuReleasesMock.mockResolvedValue(makeServiceResponse("search"));

        const req = new Request("http://localhost/api/releases/missing-ru?artist=atlas&debug=1");
        const res = await GET(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(getMissingRuReleasesMock).toHaveBeenCalledWith(
            { homeMarket: "RU", artist: "atlas" },
            { requestId: expect.any(String), includeDebug: true, liveSearchEnabled: false }
        );
    });
});
