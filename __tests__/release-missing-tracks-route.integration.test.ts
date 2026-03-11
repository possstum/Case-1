/* eslint-disable @typescript-eslint/no-explicit-any */
import { webcrypto } from "node:crypto";

type SnapshotRow = {
    id: string;
    releaseItemId: string;
    provider: "yandex_ru" | "musicbrainz";
    market: string | null;
    payloadJson: unknown;
    fetchedAt: Date;
    hash: string;
};

type MissingRow = {
    id: string;
    releaseItemId: string;
    homeMarket: string;
    compareSource: "musicbrainz";
    missingTracksJson: unknown;
    computedAt: Date;
    evidenceMode: string;
    evidencePayloadJson: unknown;
};

const snapshots: SnapshotRow[] = [];
const missingRows = new Map<string, MissingRow>();

function missingRowKey(releaseItemId: string, homeMarket: string, compareSource: string): string {
    return `${releaseItemId}|${homeMarket}|${compareSource}`;
}

const releaseTracklistSnapshotFindFirstMock = jest.fn(async (args: {
    where: {
        releaseItemId: string;
        provider: "yandex_ru" | "musicbrainz";
        market: string | null;
    };
}) => {
    const rows = snapshots
        .filter((row) => (
            row.releaseItemId === args.where.releaseItemId
            && row.provider === args.where.provider
            && row.market === args.where.market
        ))
        .sort((left, right) => right.fetchedAt.getTime() - left.fetchedAt.getTime());

    return rows[0] ?? null;
});

const missingTracksFindUniqueMock = jest.fn(async (args: {
    where: {
        releaseItemId_homeMarket_compareSource: {
            releaseItemId: string;
            homeMarket: string;
            compareSource: string;
        };
    };
}) => {
    const key = missingRowKey(
        args.where.releaseItemId_homeMarket_compareSource.releaseItemId,
        args.where.releaseItemId_homeMarket_compareSource.homeMarket,
        args.where.releaseItemId_homeMarket_compareSource.compareSource
    );
    return missingRows.get(key) ?? null;
});

const missingTracksUpsertMock = jest.fn(async (args: {
    where: {
        releaseItemId_homeMarket_compareSource: {
            releaseItemId: string;
            homeMarket: string;
            compareSource: "musicbrainz";
        };
    };
    update: Omit<MissingRow, "id" | "releaseItemId" | "homeMarket" | "compareSource">;
    create: MissingRow;
}) => {
    const key = missingRowKey(
        args.where.releaseItemId_homeMarket_compareSource.releaseItemId,
        args.where.releaseItemId_homeMarket_compareSource.homeMarket,
        args.where.releaseItemId_homeMarket_compareSource.compareSource
    );
    const existing = missingRows.get(key);
    const next: MissingRow = existing
        ? {
            ...existing,
            ...args.update,
        }
        : {
            ...args.create,
        };
    missingRows.set(key, next);
    return next;
});

jest.mock("../lib/prisma", () => ({
    prisma: {
        releaseTracklistSnapshot: {
            findFirst: (args: any) => releaseTracklistSnapshotFindFirstMock(args),
        },
        missingTracksInMarket: {
            findUnique: (args: any) => missingTracksFindUniqueMock(args),
            upsert: (args: any) => missingTracksUpsertMock(args),
        },
    },
}));

import { GET } from "../app/api/releases/[id]/missing-tracks/route";

if (!globalThis.crypto) {
    Object.defineProperty(globalThis, "crypto", {
        value: webcrypto,
        configurable: true,
    });
}

describe("GET /api/releases/:id/missing-tracks", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        snapshots.splice(0, snapshots.length);
        missingRows.clear();

        snapshots.push(
            {
                id: "snap_yandex",
                releaseItemId: "rel_100",
                provider: "yandex_ru",
                market: "RU",
                payloadJson: {
                    status: "READY",
                    tracks: [
                        { title: "Intro", position: 1, durationMs: 120000 },
                        { title: "Signal", position: 2, durationMs: 180000 },
                        { title: "Outro", position: 3, durationMs: 150000 },
                    ],
                },
                fetchedAt: new Date("2026-03-11T09:00:00.000Z"),
                hash: "hash_yandex",
            },
            {
                id: "snap_mb",
                releaseItemId: "rel_100",
                provider: "musicbrainz",
                market: null,
                payloadJson: {
                    status: "READY",
                    mbid: "mbid-123",
                    tracks: [
                        { title: "Intro", position: 1, durationMs: 120500 },
                        { title: "Signal", position: 2, durationMs: 179800 },
                        { title: "Interlude", position: 3, durationMs: 110000 },
                        { title: "Outro", position: 4, durationMs: 149500 },
                    ],
                },
                fetchedAt: new Date("2026-03-11T09:00:00.000Z"),
                hash: "hash_mb",
            }
        );
    });

    test("returns computed missing tracks and stats from synthetic snapshots", async () => {
        const request = new Request("http://localhost/api/releases/rel_100/missing-tracks?homeMarket=RU");
        const response = await GET(request, { params: Promise.resolve({ id: "rel_100" }) });
        const body = await response.json();

        expect(response.status).toBe(200);
        expect(body.releaseId).toBe("rel_100");
        expect(body.homeMarket).toBe("RU");
        expect(body.compareSource).toBe("musicbrainz");
        expect(body.stats).toEqual({
            homeCount: 3,
            compareCount: 4,
            matchedCount: 3,
            missingCount: 1,
        });
        expect(body.missingTracks).toHaveLength(1);
        expect(body.missingTracks[0].title).toBe("Interlude");
        expect(body.evidence.thresholds.durationToleranceMs).toBe(3000);

        expect(missingTracksUpsertMock).toHaveBeenCalledTimes(1);
    });
});
