import { GET } from "../app/api/cron/missing-ru-youtube-backfill/route";
import { prisma } from "../lib/prisma";
import { redis } from "../lib/redis";
import { getYouTubeApiKey } from "../lib/config/runtimeEnv";

jest.mock("../lib/prisma", () => ({
    prisma: {
        releaseSourceVariant: { findMany: jest.fn() },
        availabilityCache: { upsert: jest.fn() },
    },
}));

jest.mock("../lib/redis", () => ({
    redis: {
        get: jest.fn(),
        set: jest.fn(),
    },
}));

jest.mock("../lib/config/runtimeEnv", () => ({
    getYouTubeApiKey: jest.fn(),
}));

jest.mock("../lib/observability/logger", () => ({
    logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    },
}));

type PrismaMock = {
    releaseSourceVariant: { findMany: jest.Mock };
    availabilityCache: { upsert: jest.Mock };
};

type RedisMock = {
    get: jest.Mock;
    set: jest.Mock;
};

const prismaMock = prisma as unknown as PrismaMock;
const redisMock = redis as unknown as RedisMock;
const getYouTubeApiKeyMock = getYouTubeApiKey as jest.MockedFunction<typeof getYouTubeApiKey>;
const originalFetch = global.fetch;
const mutableEnv = process.env as Record<string, string | undefined>;
const originalNodeEnv = process.env.NODE_ENV;
const originalCronSecret = process.env.CRON_SECRET;
const originalAllowUnauthCronInDev = process.env.ALLOW_UNAUTH_CRON_IN_DEV;

function authorizedRequest(url: string): Request {
    return new Request(url, {
        headers: {
            authorization: "Bearer secret-token",
        },
    });
}

describe("GET /api/cron/missing-ru-youtube-backfill", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mutableEnv.NODE_ENV = "test";
        process.env.CRON_SECRET = "secret-token";
        delete process.env.ALLOW_UNAUTH_CRON_IN_DEV;
        getYouTubeApiKeyMock.mockReturnValue("yt-key");
        redisMock.get.mockResolvedValue("0");
        redisMock.set.mockResolvedValue("OK");
        prismaMock.releaseSourceVariant.findMany.mockResolvedValue([
            { providerId: "a", sourceId: null },
            { providerId: "b", sourceId: null },
            { providerId: "c", sourceId: null },
        ]);
        prismaMock.availabilityCache.upsert.mockResolvedValue({});
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    afterAll(() => {
        mutableEnv.NODE_ENV = originalNodeEnv;
        if (typeof originalCronSecret === "string") {
            process.env.CRON_SECRET = originalCronSecret;
        } else {
            delete process.env.CRON_SECRET;
        }
        if (typeof originalAllowUnauthCronInDev === "string") {
            process.env.ALLOW_UNAUTH_CRON_IN_DEV = originalAllowUnauthCronInDev;
        } else {
            delete process.env.ALLOW_UNAUTH_CRON_IN_DEV;
        }
    });

    test("returns 403 when cron secret is invalid", async () => {
        const res = await GET(new Request("http://localhost/api/cron/missing-ru-youtube-backfill"));
        const body = await res.json();

        expect(res.status).toBe(403);
        expect(body.code).toBe("CRON_SECRET_INVALID");
    });

    test("returns 503 when youtube key is missing", async () => {
        getYouTubeApiKeyMock.mockReturnValue("");

        const res = await GET(authorizedRequest("http://localhost/api/cron/missing-ru-youtube-backfill"));
        const body = await res.json();

        expect(res.status).toBe(503);
        expect(body.success).toBe(false);
        expect(body.message).toBe("MISSING_YOUTUBE_API_KEY");
    });

    test("fills availability cache and advances cursor", async () => {
        global.fetch = jest.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                items: [
                    { id: "a", contentDetails: { regionRestriction: { blocked: ["RU"] } } },
                    { id: "b", contentDetails: {} },
                    { id: "c", contentDetails: {} },
                ],
            }),
        } as Response);

        const res = await GET(authorizedRequest("http://localhost/api/cron/missing-ru-youtube-backfill"));
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(body.totalProviderIds).toBe(3);
        expect(body.processedIds).toBe(3);
        expect(body.upserts).toBe(12);
        expect(body.nextCursor).toBe(0);
        expect(prismaMock.availabilityCache.upsert).toHaveBeenCalledTimes(12);
        expect(redisMock.set).toHaveBeenCalledWith("missing_ru_yt_backfill_cursor", "0");
    });

    test("is idempotent across reruns via upsert", async () => {
        global.fetch = jest.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                items: [
                    { id: "a", contentDetails: {} },
                    { id: "b", contentDetails: {} },
                    { id: "c", contentDetails: {} },
                ],
            }),
        } as Response);

        await GET(authorizedRequest("http://localhost/api/cron/missing-ru-youtube-backfill"));
        await GET(authorizedRequest("http://localhost/api/cron/missing-ru-youtube-backfill"));

        expect(prismaMock.availabilityCache.upsert).toHaveBeenCalled();
        expect(prismaMock.availabilityCache.upsert.mock.calls.length).toBe(24);
    });
});
