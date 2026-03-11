import { webcrypto } from "node:crypto";

jest.mock("../lib/prisma", () => ({
    prisma: {
        missingInMarket: {
            count: jest.fn(),
            findMany: jest.fn(),
        },
        availabilityCache: {
            findMany: jest.fn(),
        },
        releaseItem: {
            findMany: jest.fn(),
        },
    },
}));

jest.mock("../lib/config/runtimeEnv", () => ({
    getEnabledCatalogProviders: jest.fn(() => ["youtube", "yandex"]),
    getEnabledCatalogSourcesQueryValue: jest.fn(() => "youtube_music,yandex_music"),
}));

import { GET } from "../app/api/releases/missing-ru/route";
import { prisma } from "../lib/prisma";

if (!globalThis.crypto) {
    Object.defineProperty(globalThis, "crypto", {
        value: webcrypto,
        configurable: true,
    });
}

type PrismaMock = {
    missingInMarket: {
        count: jest.Mock;
        findMany: jest.Mock;
    };
    availabilityCache: {
        findMany: jest.Mock;
    };
    releaseItem: {
        findMany: jest.Mock;
    };
};

const prismaMock = prisma as unknown as PrismaMock;

describe("GET /api/releases/missing-ru index-first integration", () => {
    const previousIndexEnv = process.env.MISSING_RU_INDEX_PRIMARY_ENABLED;
    const previousLiveEnv = process.env.MISSING_RU_LIVE_PIPELINE_ENABLED;

    beforeEach(() => {
        jest.clearAllMocks();
        process.env.MISSING_RU_INDEX_PRIMARY_ENABLED = "1";
        process.env.MISSING_RU_LIVE_PIPELINE_ENABLED = "0";

        const rows = [
            {
                score: 0.92,
                evidenceMode: "confirmed",
                evidenceReason: "YOUTUBE_REGION_BLOCKED",
                missingPlatforms: ["youtube_music"],
                releaseItem: {
                    id: "idx-1",
                    title: "One",
                    artist: "Artist One",
                    coverUrl: null,
                    release: new Date("2026-03-01T00:00:00.000Z"),
                    createdAt: new Date("2026-03-01T00:00:00.000Z"),
                    variants: [
                        {
                            sourceProvider: "youtube",
                            sourceId: "yt_1",
                            provider: "youtube",
                            providerId: "yt_1",
                            isPlayable: true,
                        },
                    ],
                },
            },
            {
                score: 0.85,
                evidenceMode: "mixed",
                evidenceReason: "YANDEX_REGION_BLOCKED",
                missingPlatforms: ["yandex_music"],
                releaseItem: {
                    id: "idx-2",
                    title: "Two",
                    artist: "Artist Two",
                    coverUrl: null,
                    release: new Date("2026-03-02T00:00:00.000Z"),
                    createdAt: new Date("2026-03-02T00:00:00.000Z"),
                    variants: [
                        {
                            sourceProvider: "yandex",
                            sourceId: "ya_2",
                            provider: "yandex",
                            providerId: "ya_2",
                            isPlayable: true,
                        },
                    ],
                },
            },
            {
                score: 0.8,
                evidenceMode: "policy",
                evidenceReason: "FOUND_IN_COMPARE_SEARCH",
                policyConfidence: "HIGH",
                missingPlatforms: ["youtube_music"],
                releaseItem: {
                    id: "idx-3",
                    title: "Three",
                    artist: "Artist Three",
                    coverUrl: null,
                    release: new Date("2026-03-03T00:00:00.000Z"),
                    createdAt: new Date("2026-03-03T00:00:00.000Z"),
                    variants: [
                        {
                            sourceProvider: "youtube",
                            sourceId: "yt_3",
                            provider: "youtube",
                            providerId: "yt_3",
                            isPlayable: true,
                        },
                    ],
                },
            },
            {
                score: 0.78,
                evidenceMode: "policy",
                evidenceReason: "FOUND_ON_OTHER_PROVIDER",
                policyConfidence: "MEDIUM",
                missingPlatforms: ["youtube_music"],
                releaseItem: {
                    id: "idx-4",
                    title: "Four",
                    artist: "Artist Four",
                    coverUrl: null,
                    release: new Date("2026-03-04T00:00:00.000Z"),
                    createdAt: new Date("2026-03-04T00:00:00.000Z"),
                    variants: [
                        {
                            sourceProvider: "youtube",
                            sourceId: "yt_4",
                            provider: "youtube",
                            providerId: "yt_4",
                            isPlayable: true,
                        },
                    ],
                },
            },
        ];

        const matchesWhere = (row: typeof rows[number], where: Record<string, unknown> | undefined): boolean => {
            if (!where) return true;

            let matches = true;
            if ("evidenceMode" in where) {
                const evidenceWhere = where.evidenceMode;
                if (typeof evidenceWhere === "string") {
                    matches = matches && row.evidenceMode === evidenceWhere;
                } else if (evidenceWhere && typeof evidenceWhere === "object" && "in" in evidenceWhere) {
                    const values = (evidenceWhere as { in?: string[] }).in ?? [];
                    matches = matches && values.includes(row.evidenceMode);
                }
            }

            if ("policyConfidence" in where) {
                const policyConfidenceWhere = where.policyConfidence;
                if (policyConfidenceWhere === null) {
                    matches = matches && !row.policyConfidence;
                } else if (typeof policyConfidenceWhere === "string") {
                    matches = matches && row.policyConfidence === policyConfidenceWhere;
                }
            }

            if (Array.isArray(where.OR)) {
                const orMatched = where.OR.some((branch) =>
                    Boolean(branch && typeof branch === "object")
                    && matchesWhere(row, branch as Record<string, unknown>)
                );
                matches = matches && orMatched;
            }

            return matches;
        };

        prismaMock.missingInMarket.count.mockImplementation(async ({ where }: { where?: Record<string, unknown> }) => {
            return rows.filter((row) => matchesWhere(row, where)).length;
        });
        prismaMock.missingInMarket.findMany.mockImplementation(async ({ where }: { where?: Record<string, unknown> }) => {
            return rows.filter((row) => matchesWhere(row, where));
        });
    });

    afterAll(() => {
        process.env.MISSING_RU_INDEX_PRIMARY_ENABLED = previousIndexEnv;
        process.env.MISSING_RU_LIVE_PIPELINE_ENABLED = previousLiveEnv;
    });

    test("returns confirmed-only evidence mode with totals and avoids live availability calls", async () => {
        const req = new Request("http://localhost/api/releases/missing-ru?evidenceMode=confirmed&limit=20&offset=0");
        const res = await GET(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(body.source).toBe("index");
        expect(body.total).toBe(2);
        expect(body.meta.total).toBe(2);
        expect(body.meta.totalConfirmed).toBe(2);
        expect(body.meta.totalPolicy).toBe(2);
        expect(body.meta.totalAll).toBe(4);
        expect(body.meta.policyConfidenceBreakdown).toEqual({ HIGH: 1, MEDIUM: 1 });
        expect(body.items).toHaveLength(2);

        expect(prismaMock.missingInMarket.count).toHaveBeenCalledTimes(6);
        expect(prismaMock.missingInMarket.findMany).toHaveBeenCalledTimes(1);
        expect(prismaMock.availabilityCache.findMany).not.toHaveBeenCalled();
        expect(prismaMock.releaseItem.findMany).not.toHaveBeenCalled();
    });

    test("returns policy-only evidence mode with stable totals", async () => {
        const req = new Request("http://localhost/api/releases/missing-ru?evidenceMode=policy&limit=20&offset=0");
        const res = await GET(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(body.source).toBe("index");
        expect(body.total).toBe(1);
        expect(body.meta.total).toBe(1);
        expect(body.meta.totalConfirmed).toBe(2);
        expect(body.meta.totalPolicy).toBe(2);
        expect(body.meta.totalAll).toBe(4);
        expect(body.meta.policyConfidenceBreakdown).toEqual({ HIGH: 1, MEDIUM: 1 });
        expect(body.items).toHaveLength(1);
    });

    test("returns all evidence mode with stable totals", async () => {
        const req = new Request("http://localhost/api/releases/missing-ru?evidenceMode=all&limit=20&offset=0");
        const res = await GET(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(body.source).toBe("index");
        expect(body.total).toBe(3);
        expect(body.meta.total).toBe(3);
        expect(body.meta.totalConfirmed).toBe(2);
        expect(body.meta.totalPolicy).toBe(2);
        expect(body.meta.totalAll).toBe(4);
        expect(body.meta.policyConfidenceBreakdown).toEqual({ HIGH: 1, MEDIUM: 1 });
        expect(body.items).toHaveLength(3);
    });

    test("includePolicy=false maps to confirmed mode", async () => {
        const req = new Request("http://localhost/api/releases/missing-ru?includePolicy=false&limit=20&offset=0");
        const res = await GET(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(body.meta.total).toBe(2);
        expect(body.items).toHaveLength(2);
        expect(prismaMock.missingInMarket.findMany).toHaveBeenCalledTimes(1);
    });

    test("includePolicy=true returns HIGH policy by default", async () => {
        const req = new Request("http://localhost/api/releases/missing-ru?includePolicy=true&evidenceMode=policy&limit=20&offset=0");
        const res = await GET(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(body.total).toBe(1);
        expect(body.items).toHaveLength(1);
        expect(body.items[0].id).toBe("idx-3");
        expect(body.items[0].policyConfidence).toBe("HIGH");
    });
});
