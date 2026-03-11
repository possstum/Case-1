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

const snapshots: SnapshotRow[] = [];

const releaseItemFindUniqueMock = jest.fn(async (args: { where: { id: string } }) => {
    if (args.where.id !== "rel_refresh") return null;
    return {
        id: "rel_refresh",
        title: "Aurora Signals",
        artist: "Helix",
        release: new Date("2026-03-01T00:00:00.000Z"),
    };
});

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

const releaseTracklistSnapshotCreateMock = jest.fn(async (args: { data: SnapshotRow }) => {
    snapshots.push(args.data);
    return args.data;
});

const releaseTracklistSnapshotUpdateMock = jest.fn(async (args: {
    where: { id: string };
    data: Partial<SnapshotRow>;
}) => {
    const row = snapshots.find((item) => item.id === args.where.id);
    if (!row) throw new Error("SNAPSHOT_NOT_FOUND");
    Object.assign(row, args.data);
    return row;
});

jest.mock("../lib/prisma", () => ({
    prisma: {
        releaseItem: {
            findUnique: (args: any) => releaseItemFindUniqueMock(args),
        },
        releaseTracklistSnapshot: {
            findFirst: (args: any) => releaseTracklistSnapshotFindFirstMock(args),
            create: (args: any) => releaseTracklistSnapshotCreateMock(args),
            update: (args: any) => releaseTracklistSnapshotUpdateMock(args),
        },
    },
}));

import { refreshTracklistSnapshotsForRelease } from "../lib/services/tracklistMissingService";

if (!globalThis.crypto) {
    Object.defineProperty(globalThis, "crypto", {
        value: webcrypto,
        configurable: true,
    });
}

describe("tracklist snapshot refresh", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        snapshots.splice(0, snapshots.length);
    });

    test("uses mocked MusicBrainz client to create snapshot", async () => {
        const musicBrainzSearchMock = jest.fn().mockResolvedValue([
            {
                mbid: "mbid_refresh_1",
                title: "Aurora Signals",
                artist: "Helix",
                date: "2026-03-01",
                trackCount: 2,
            },
        ]);
        const musicBrainzFetchMock = jest.fn().mockResolvedValue({
            mbid: "mbid_refresh_1",
            title: "Aurora Signals",
            artist: "Helix",
            date: "2026-03-01",
            trackCount: 2,
            tracks: [
                { title: "Alpha", artist: "Helix", position: 1, durationMs: 120000, recordingId: "r1" },
                { title: "Beta", artist: "Helix", position: 2, durationMs: 140000, recordingId: "r2" },
            ],
        });

        const yandexSearchMock = jest.fn().mockResolvedValue([
            {
                albumId: "ya_album_1",
                title: "Aurora Signals",
                artist: "Helix",
                trackCount: 2,
                year: 2026,
            },
        ]);
        const yandexTracklistMock = jest.fn().mockResolvedValue({
            albumId: "ya_album_1",
            title: "Aurora Signals",
            artist: "Helix",
            trackCount: 2,
            year: 2026,
            tracks: [
                { id: "y1", title: "Alpha", artist: "Helix", position: 1, durationMs: 120000 },
                { id: "y2", title: "Beta", artist: "Helix", position: 2, durationMs: 140000 },
            ],
        });

        const result = await refreshTracklistSnapshotsForRelease(
            {
                releaseItemId: "rel_refresh",
                homeMarket: "RU",
            },
            {
                now: () => new Date("2026-03-11T10:00:00.000Z"),
                musicBrainzClient: {
                    searchReleases: musicBrainzSearchMock,
                    fetchReleaseTracklist: musicBrainzFetchMock,
                },
                yandexClient: {
                    searchAlbums: yandexSearchMock,
                    fetchAlbumTracklist: yandexTracklistMock,
                },
            }
        );

        expect(result.tracklistSnapshotsFetched).toBe(2);
        expect(musicBrainzSearchMock).toHaveBeenCalledTimes(1);
        expect(musicBrainzFetchMock).toHaveBeenCalledWith("mbid_refresh_1");
        expect(snapshots.some((row) => row.provider === "musicbrainz")).toBe(true);
        expect(snapshots.some((row) => row.provider === "yandex_ru")).toBe(true);
    });
});
