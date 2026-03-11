import { webcrypto } from "node:crypto";

const runMissingRuIngestionMock = jest.fn();
const runTracklistMissingBackfillMock = jest.fn();
const runMissingRuGcMock = jest.fn();

jest.mock("../lib/services/missingRuIngestionService", () => ({
    runMissingRuIngestion: (...args: unknown[]) => runMissingRuIngestionMock(...args),
}));

jest.mock("../lib/services/tracklistMissingService", () => ({
    runTracklistMissingBackfill: (...args: unknown[]) => runTracklistMissingBackfillMock(...args),
}));

jest.mock("../lib/services/missingRuGcService", () => ({
    runMissingRuGc: (...args: unknown[]) => runMissingRuGcMock(...args),
}));

jest.mock("../lib/observability/logger", () => ({
    logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        metric: jest.fn(),
    },
}));

import { GET } from "../app/api/cron/ingest-missing-ru/route";

if (!globalThis.crypto) {
    Object.defineProperty(globalThis, "crypto", {
        value: webcrypto,
        configurable: true,
    });
}

describe("GET /api/cron/ingest-missing-ru", () => {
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

    beforeEach(() => {
        jest.clearAllMocks();
        mutableEnv.NODE_ENV = "test";
        process.env.CRON_SECRET = "secret-token";
        delete process.env.ALLOW_UNAUTH_CRON_IN_DEV;

        runMissingRuIngestionMock.mockResolvedValue({
            missingRowsUpserted: 2,
            durationMs: 120,
        });

        runTracklistMissingBackfillMock.mockResolvedValue({
            homeMarket: "RU",
            mode: "full",
            limit: 20,
            cursor: null,
            processedReleases: 1,
            tracklistSnapshotsFetched: 2,
            missingTracksComputed: 1,
            mbCacheHit: 1,
            mbCacheMiss: 2,
            mbRateLimitedCount: 0,
            yandexTracklistFetchFailCount: 0,
            missingTracksNotSupportedCount: 0,
            skippedReleases: 0,
            durationMs: 10,
        });

        runMissingRuGcMock.mockResolvedValue({
            snapshotsDeleted: 11,
            snapshotsDeduped: 5,
            mbCacheDeleted: 7,
            durationMs: 42,
        });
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

    test("returns 503 when CRON_SECRET is not configured in production", async () => {
        mutableEnv.NODE_ENV = "production";
        delete process.env.CRON_SECRET;

        const res = await GET(new Request("http://localhost/api/cron/ingest-missing-ru"));
        const body = await res.json();

        expect(res.status).toBe(503);
        expect(body.code).toBe("CRON_SECRET_NOT_CONFIGURED");
        expect(body.message).toBe("set CRON_SECRET env");
        expect(runMissingRuIngestionMock).not.toHaveBeenCalled();
    });

    test("returns 403 when CRON_SECRET is set but token is missing", async () => {
        const res = await GET(new Request("http://localhost/api/cron/ingest-missing-ru"));
        const body = await res.json();

        expect(res.status).toBe(403);
        expect(body.code).toBe("CRON_SECRET_INVALID");
        expect(body.message).toBe("invalid cron secret");
    });

    test("uses mode=full and default tracklistLimit=20", async () => {
        const req = authorizedRequest("http://localhost/api/cron/ingest-missing-ru?mode=full&daysBack=2&maxCandidates=50&dryRun=0");
        const res = await GET(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(body.mode).toBe("full");

        expect(runMissingRuIngestionMock).toHaveBeenCalledTimes(1);
        expect(runMissingRuIngestionMock.mock.calls[0][0]).toEqual(expect.objectContaining({
            daysBack: 2,
            maxCandidates: 50,
            dryRun: false,
            homeMarket: "RU",
            compareMarkets: ["US", "GB", "DE"],
        }));

        expect(runTracklistMissingBackfillMock).toHaveBeenCalledTimes(1);
        expect(runTracklistMissingBackfillMock.mock.calls[0][0]).toEqual(expect.objectContaining({
            homeMarket: "RU",
            limit: 20,
            mode: "full",
        }));
        expect(runMissingRuGcMock).not.toHaveBeenCalled();
    });

    test("mode=index_only skips tracklist step", async () => {
        const req = authorizedRequest("http://localhost/api/cron/ingest-missing-ru?mode=index_only&daysBack=1&maxCandidates=10&dryRun=0");
        const res = await GET(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(body.mode).toBe("index_only");
        expect(runMissingRuIngestionMock).toHaveBeenCalledTimes(1);
        expect(runTracklistMissingBackfillMock).not.toHaveBeenCalled();
        expect(body.tracklistBackfill.limit).toBe(20);
        expect(runMissingRuGcMock).not.toHaveBeenCalled();
    });

    test("mode=gc supports dryRun and returns gc summary payload", async () => {
        const req = authorizedRequest(
            "http://localhost/api/cron/ingest-missing-ru?mode=gc&snapshotKeep=2&snapshotMaxAgeDays=60&mbCacheMaxAgeDays=30&dryRun=1"
        );
        const res = await GET(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(body.mode).toBe("gc");
        expect(body.snapshotsDeleted).toBe(11);
        expect(body.snapshotsDeduped).toBe(5);
        expect(body.mbCacheDeleted).toBe(7);
        expect(body.durationMs).toBe(42);
        expect(body.gc).toEqual({
            snapshotsDeleted: 11,
            snapshotsDeduped: 5,
            mbCacheDeleted: 7,
            durationMs: 42,
        });
        expect(runMissingRuGcMock).toHaveBeenCalledWith(expect.objectContaining({
            snapshotKeep: 2,
            snapshotMaxAgeDays: 60,
            mbCacheMaxAgeDays: 30,
            dryRun: true,
        }));
        expect(runMissingRuIngestionMock).not.toHaveBeenCalled();
        expect(runTracklistMissingBackfillMock).not.toHaveBeenCalled();
    });

    test("mode=gc supports real run", async () => {
        runMissingRuGcMock.mockResolvedValueOnce({
            snapshotsDeleted: 3,
            snapshotsDeduped: 1,
            mbCacheDeleted: 2,
            durationMs: 19,
        });

        const req = authorizedRequest(
            "http://localhost/api/cron/ingest-missing-ru?mode=gc&snapshotKeep=2&snapshotMaxAgeDays=60&mbCacheMaxAgeDays=30&dryRun=0"
        );
        const res = await GET(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.mode).toBe("gc");
        expect(body.snapshotsDeleted).toBe(3);
        expect(body.snapshotsDeduped).toBe(1);
        expect(body.mbCacheDeleted).toBe(2);
        expect(body.durationMs).toBe(19);
        expect(runMissingRuGcMock).toHaveBeenCalledWith(expect.objectContaining({
            dryRun: false,
        }));
    });
});
