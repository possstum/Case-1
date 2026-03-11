import { runMissingRuIngestion } from "../lib/services/missingRuIngestionService";
import { logger } from "../lib/observability/logger";

const mutableEnv = process.env as Record<string, string | undefined>;

jest.mock("../lib/observability/logger", () => ({
    logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        metric: jest.fn(),
    },
}));

describe("missing RU ingestion service", () => {
    const loggerMock = logger as jest.Mocked<typeof logger>;
    const previousPolicyEnableYoutube = process.env.MISSING_RU_POLICY_ENABLE_YOUTUBE;
    const previousPolicyEnableYandex = process.env.MISSING_RU_POLICY_ENABLE_YANDEX;

    beforeEach(() => {
        jest.clearAllMocks();
        process.env.MISSING_RU_POLICY_ENABLE_YOUTUBE = "1";
        process.env.MISSING_RU_POLICY_ENABLE_YANDEX = "0";
    });

    afterAll(() => {
        process.env.MISSING_RU_POLICY_ENABLE_YOUTUBE = previousPolicyEnableYoutube;
        process.env.MISSING_RU_POLICY_ENABLE_YANDEX = previousPolicyEnableYandex;
    });

    test("A) dryRun computes metrics but does not write to DB", async () => {
        const upsertCanonicalRelease = jest.fn(async () => "rel_new");
        const upsertMissingRow = jest.fn(async () => undefined);
        const deleteMissingRow = jest.fn(async () => undefined);

        const result = await runMissingRuIngestion(
            {
                daysBack: 7,
                homeMarket: "RU",
                compareMarkets: ["US", "GB", "DE"],
                maxCandidates: 500,
                dryRun: true,
                requestId: "dry-run",
            },
            {
                fetchDbRecentCandidates: async () => ({
                    candidates: [
                        {
                            seedSource: "db_recent",
                            provider: "youtube",
                            providerId: "yt_1",
                            title: "Dry Run Track",
                            artist: "Dry Run Artist",
                            coverUrl: null,
                            releaseDate: new Date("2026-03-01T00:00:00.000Z"),
                            externalUrl: "https://www.youtube.com/watch?v=yt_1",
                            discoveredAt: new Date("2026-03-09T00:00:00.000Z"),
                            releaseType: "track",
                        },
                    ],
                } as never),
                fetchDiscoveryFeedCandidates: async () => ({ candidates: [] } as never),
                fetchYouTubeSeedCandidates: async () => ({ candidates: [] } as never),
                fetchYandexSeedCandidates: async () => ({ candidates: [] } as never),
                fetchExistingVariants: async () => ([]),
                upsertCanonicalRelease,
                fetchReleasesByIds: async () => ([]),
                fetchAvailabilityRows: async () => ([]),
                upsertMissingRow,
                deleteMissingRow,
            }
        );

        expect(result.candidatesFetched).toBe(1);
        expect(result.variantsUpserted).toBe(0);
        expect(result.releasesUpserted).toBe(0);
        expect(result.missingRowsUpserted).toBe(0);
        expect(result.confirmedUpserted).toBe(0);
        expect(result.policyUpserted).toBe(0);
        expect(result.candidatesBySeedSource.db_recent).toBe(1);
        expect(result.strictMissingRate).toBe(0);
        expect(result.skippedUnknownRate).toBe(0);
        expect(upsertCanonicalRelease).not.toHaveBeenCalled();
        expect(upsertMissingRow).not.toHaveBeenCalled();
        expect(deleteMissingRow).not.toHaveBeenCalled();
    });

    test("B) ingestion upsert is idempotent across two sequential runs", async () => {
        const variantState = new Map<string, {
            releaseItemId: string;
            updatedAt: Date;
            releaseItemUpdatedAt: Date;
            provider: "youtube" | "yandex";
            providerId: string;
        }>();
        const releaseState = new Map<string, {
            id: string;
            title: string;
            artist: string;
            coverUrl: string | null;
            release: Date | null;
            createdAt: Date;
            variants: Array<{
                sourceProvider: string;
                sourceId: string;
                provider: string | null;
                providerId: string | null;
            }>;
        }>();
        const missingIndexState = new Map<string, { releaseItemId: string }>();

        const getOverrides = () => ({
            fetchDbRecentCandidates: async () => ({
                candidates: [
                    {
                        seedSource: "db_recent",
                        provider: "youtube",
                        providerId: "yt_stable_1",
                        title: "Stable Track",
                        artist: "Stable Artist",
                        coverUrl: null,
                        releaseDate: new Date("2026-03-01T00:00:00.000Z"),
                        externalUrl: "https://www.youtube.com/watch?v=yt_stable_1",
                        discoveredAt: new Date("2026-03-09T00:00:00.000Z"),
                        releaseType: "track",
                    },
                ],
            } as never),
            fetchDiscoveryFeedCandidates: async () => ({ candidates: [] } as never),
            fetchYouTubeSeedCandidates: async () => ({ candidates: [] } as never),
            fetchYandexSeedCandidates: async () => ({ candidates: [] } as never),
            fetchExistingVariants: async ({ keys }: { keys: Array<{ provider: "youtube" | "yandex"; providerId: string }> }) => {
                return keys
                    .map((key) => variantState.get(`${key.provider}:${key.providerId}`))
                    .filter((row): row is {
                        releaseItemId: string;
                        updatedAt: Date;
                        releaseItemUpdatedAt: Date;
                        provider: "youtube" | "yandex";
                        providerId: string;
                    } => Boolean(row));
            },
            upsertCanonicalRelease: async ({ candidate }: { candidate: { provider: "youtube" | "yandex"; providerId: string; title: string; artist: string } }) => {
                const key = `${candidate.provider}:${candidate.providerId}`;
                const existing = variantState.get(key);
                if (existing) {
                    return existing.releaseItemId;
                }

                const releaseItemId = "rel_stable_1";
                const now = new Date();
                variantState.set(key, {
                    provider: candidate.provider,
                    providerId: candidate.providerId,
                    releaseItemId,
                    updatedAt: now,
                    releaseItemUpdatedAt: now,
                });
                releaseState.set(releaseItemId, {
                    id: releaseItemId,
                    title: candidate.title,
                    artist: candidate.artist,
                    coverUrl: null,
                    release: new Date("2026-03-01T00:00:00.000Z"),
                    createdAt: new Date("2026-03-01T00:00:00.000Z"),
                    variants: [
                        {
                            sourceProvider: candidate.provider,
                            sourceId: candidate.providerId,
                            provider: candidate.provider,
                            providerId: candidate.providerId,
                        },
                    ],
                });

                return releaseItemId;
            },
            fetchReleasesByIds: async ({ releaseItemIds }: { releaseItemIds: string[] }) => {
                return releaseItemIds
                    .map((id) => releaseState.get(id))
                    .filter((row): row is {
                        id: string;
                        title: string;
                        artist: string;
                        coverUrl: string | null;
                        release: Date | null;
                        createdAt: Date;
                        variants: Array<{
                            sourceProvider: string;
                            sourceId: string;
                            provider: string | null;
                            providerId: string | null;
                        }>;
                    } => Boolean(row));
            },
            fetchAvailabilityRows: async ({ pairs, markets }: { pairs: Array<{ provider: "youtube" | "yandex"; providerId: string }>; markets: string[] }) => {
                const rows: Array<{ provider: string; providerId: string; market: string; status: string; reason: string | null }> = [];
                for (const pair of pairs) {
                    for (const market of markets) {
                        rows.push({
                            provider: pair.provider,
                            providerId: pair.providerId,
                            market,
                            status: market === "RU" ? "UNAVAILABLE" : "AVAILABLE",
                            reason: market === "RU" ? "YOUTUBE_REGION_BLOCKED" : "YOUTUBE_REGION_ALLOWED",
                        });
                    }
                }

                return rows;
            },
            upsertMissingRow: async ({ releaseItemId }: { releaseItemId: string }) => {
                missingIndexState.set(releaseItemId, { releaseItemId });
            },
            deleteMissingRow: async ({ releaseItemId }: { releaseItemId: string }) => {
                missingIndexState.delete(releaseItemId);
            },
        });

        const firstRun = await runMissingRuIngestion(
            {
                daysBack: 7,
                homeMarket: "RU",
                compareMarkets: ["US", "GB", "DE"],
                maxCandidates: 500,
                dryRun: false,
                requestId: "idempotent-1",
            },
            getOverrides()
        );

        const secondRun = await runMissingRuIngestion(
            {
                daysBack: 7,
                homeMarket: "RU",
                compareMarkets: ["US", "GB", "DE"],
                maxCandidates: 500,
                dryRun: false,
                requestId: "idempotent-2",
            },
            getOverrides()
        );

        expect(firstRun.variantsUpserted).toBe(1);
        expect(firstRun.releasesUpserted).toBe(1);
        expect(firstRun.missingRowsUpserted).toBe(1);
        expect(firstRun.confirmedUpserted).toBe(1);
        expect(firstRun.policyUpserted).toBe(0);

        expect(secondRun.variantsUpserted).toBe(0);
        expect(secondRun.releasesUpserted).toBe(0);

        expect(variantState.size).toBe(1);
        expect(releaseState.size).toBe(1);
        expect(missingIndexState.size).toBe(1);
    });

    test("C) response contains seed/provider breakdowns and emits ingestion metrics", async () => {
        const result = await runMissingRuIngestion(
            {
                daysBack: 7,
                homeMarket: "RU",
                compareMarkets: ["US", "GB", "DE"],
                maxCandidates: 100,
                maxPerSeed: 20,
                dryRun: false,
                requestId: "breakdown-test",
            },
            {
                fetchDbRecentCandidates: async () => ({
                    candidates: [
                        {
                            seedSource: "db_recent",
                            canonicalId: "rel_1",
                            provider: "youtube",
                            providerId: "yt_seed_1",
                            title: "Seed One",
                            artist: "Artist One",
                            coverUrl: null,
                            releaseDate: new Date("2026-03-01T00:00:00.000Z"),
                            externalUrl: "https://www.youtube.com/watch?v=yt_seed_1",
                            discoveredAt: new Date("2026-03-10T00:00:00.000Z"),
                            releaseType: "track",
                        },
                    ],
                } as never),
                fetchDiscoveryFeedCandidates: async () => ({
                    candidates: [
                        {
                            seedSource: "discovery_feed",
                            canonicalId: "rel_2",
                            provider: "yandex",
                            providerId: "ya_seed_2",
                            title: "Seed Two",
                            artist: "Artist Two",
                            coverUrl: null,
                            releaseDate: new Date("2026-03-01T00:00:00.000Z"),
                            externalUrl: "https://music.yandex.ru/track/ya_seed_2",
                            discoveredAt: new Date("2026-03-10T00:00:00.000Z"),
                            releaseType: "track",
                        },
                    ],
                } as never),
                fetchYouTubeSeedCandidates: async () => ({
                    candidates: [],
                    providerCalls: [
                        {
                            provider: "youtube",
                            outcome: "cache",
                            count: 2,
                        },
                    ],
                } as never),
                fetchYandexSeedCandidates: async () => ({
                    candidates: [],
                    providerCalls: [
                        {
                            provider: "yandex",
                            outcome: "live",
                            count: 1,
                        },
                    ],
                } as never),
                fetchExistingVariants: async () => ([
                    {
                        provider: "youtube",
                        providerId: "yt_seed_1",
                        releaseItemId: "rel_1",
                        updatedAt: new Date("2026-03-10T00:00:00.000Z"),
                        releaseItemUpdatedAt: new Date("2026-03-08T00:00:00.000Z"),
                    },
                    {
                        provider: "yandex",
                        providerId: "ya_seed_2",
                        releaseItemId: "rel_2",
                        updatedAt: new Date("2026-03-10T00:00:00.000Z"),
                        releaseItemUpdatedAt: new Date("2026-03-08T00:00:00.000Z"),
                    },
                ]),
                upsertCanonicalRelease: async () => "",
                fetchReleasesByIds: async () => ([
                    {
                        id: "rel_1",
                        title: "Seed One",
                        artist: "Artist One",
                        coverUrl: null,
                        release: new Date("2026-03-01T00:00:00.000Z"),
                        createdAt: new Date("2026-03-01T00:00:00.000Z"),
                        variants: [
                            {
                                sourceProvider: "youtube",
                                sourceId: "yt_seed_1",
                                provider: "youtube",
                                providerId: "yt_seed_1",
                            },
                        ],
                    },
                    {
                        id: "rel_2",
                        title: "Seed Two",
                        artist: "Artist Two",
                        coverUrl: null,
                        release: new Date("2026-03-01T00:00:00.000Z"),
                        createdAt: new Date("2026-03-01T00:00:00.000Z"),
                        variants: [
                            {
                                sourceProvider: "yandex",
                                sourceId: "ya_seed_2",
                                provider: "yandex",
                                providerId: "ya_seed_2",
                            },
                        ],
                    },
                ] as never),
                fetchAvailabilityRows: async () => ([
                    { provider: "youtube", providerId: "yt_seed_1", market: "RU", status: "UNAVAILABLE", reason: "YOUTUBE_REGION_BLOCKED" },
                    { provider: "youtube", providerId: "yt_seed_1", market: "US", status: "AVAILABLE", reason: "YOUTUBE_REGION_ALLOWED" },
                    { provider: "youtube", providerId: "yt_seed_1", market: "GB", status: "AVAILABLE", reason: "YOUTUBE_REGION_ALLOWED" },
                    { provider: "youtube", providerId: "yt_seed_1", market: "DE", status: "AVAILABLE", reason: "YOUTUBE_REGION_ALLOWED" },
                    { provider: "yandex", providerId: "ya_seed_2", market: "RU", status: "UNAVAILABLE", reason: "YANDEX_REGION_BLOCKED" },
                    { provider: "yandex", providerId: "ya_seed_2", market: "US", status: "AVAILABLE", reason: "YANDEX_REGION_ALLOWED" },
                    { provider: "yandex", providerId: "ya_seed_2", market: "GB", status: "AVAILABLE", reason: "YANDEX_REGION_ALLOWED" },
                    { provider: "yandex", providerId: "ya_seed_2", market: "DE", status: "AVAILABLE", reason: "YANDEX_REGION_ALLOWED" },
                ] as never),
                upsertMissingRow: async () => undefined,
                deleteMissingRow: async () => undefined,
            }
        );

        expect(result.candidatesBySeedSource.db_recent).toBe(1);
        expect(result.candidatesBySeedSource.discovery_feed).toBe(1);
        expect(result.processedByProvider.youtube).toBe(1);
        expect(result.processedByProvider.yandex).toBe(1);
        expect(result.strictMissingRate).toBe(1);
        expect(result.skippedUnknownRate).toBe(0);
        expect(result.confirmedUpserted).toBe(2);
        expect(result.policyUpserted).toBe(0);
        expect(result.providerCallStats.youtube.cache).toBe(2);
        expect(result.providerCallStats.yandex.live).toBe(1);

        expect(loggerMock.metric).toHaveBeenCalledWith(
            "ingest_strict_missing_rate",
            1,
            expect.any(Object)
        );
        expect(loggerMock.metric).toHaveBeenCalledWith(
            "ingest_skipped_unknown_rate",
            0,
            expect.any(Object)
        );
        expect(loggerMock.metric).toHaveBeenCalledWith(
            "ingest_provider_calls",
            2,
            expect.objectContaining({ provider: "youtube", outcome: "cache" })
        );
    });

    test("D) policy inference indexes when RU home search not found and compare search found", async () => {
        const upsertMissingRow = jest.fn(async () => undefined);
        const result = await runMissingRuIngestion(
            {
                daysBack: 7,
                homeMarket: "RU",
                compareMarkets: ["US", "GB", "DE"],
                maxCandidates: 100,
                dryRun: false,
                requestId: "policy-infer-compare-found",
            },
            {
                fetchDbRecentCandidates: async () => ({
                    candidates: [{
                        seedSource: "db_recent",
                        canonicalId: "rel_policy_1",
                        provider: "youtube",
                        providerId: "yt_policy_1",
                        title: "Policy Track",
                        artist: "Policy Artist",
                        coverUrl: null,
                        releaseDate: new Date("2026-03-01T00:00:00.000Z"),
                        externalUrl: "https://www.youtube.com/watch?v=yt_policy_1",
                        discoveredAt: new Date("2026-03-10T00:00:00.000Z"),
                        releaseType: "track",
                    }],
                } as never),
                fetchDiscoveryFeedCandidates: async () => ({ candidates: [] } as never),
                fetchYouTubeSeedCandidates: async () => ({ candidates: [] } as never),
                fetchYandexSeedCandidates: async () => ({ candidates: [] } as never),
                fetchExistingVariants: async () => ([
                    {
                        provider: "youtube",
                        providerId: "yt_policy_1",
                        releaseItemId: "rel_policy_1",
                        updatedAt: new Date("2026-03-10T00:00:00.000Z"),
                        releaseItemUpdatedAt: new Date("2026-03-10T00:00:00.000Z"),
                    },
                ]),
                upsertCanonicalRelease: async () => "",
                fetchReleasesByIds: async () => ([
                    {
                        id: "rel_policy_1",
                        title: "Policy Track",
                        artist: "Policy Artist",
                        coverUrl: null,
                        release: new Date("2026-03-01T00:00:00.000Z"),
                        createdAt: new Date("2026-03-01T00:00:00.000Z"),
                        variants: [
                            {
                                sourceProvider: "youtube",
                                sourceId: "yt_policy_1",
                                provider: "youtube",
                                providerId: "yt_policy_1",
                            },
                        ],
                    },
                ] as never),
                fetchAvailabilityRows: async () => ([] as never),
                searchProviderVariants: async ({ market }) => {
                    if (market === "RU") return [];
                    if (market === "US" || market === "GB") {
                        return [{
                            sourceProvider: "youtube",
                            sourceId: "yt_policy_1",
                            provider: "youtube",
                            providerId: "yt_policy_1",
                            externalUrl: "https://www.youtube.com/watch?v=yt_policy_1",
                            url: "https://www.youtube.com/watch?v=yt_policy_1",
                            embedUrl: "https://www.youtube.com/embed/yt_policy_1",
                            previewUrl: null,
                            previewKind: "NONE",
                            title: "Policy Track",
                            artist: "Policy Artist",
                            coverUrl: null,
                            releaseType: "track",
                            isPlayable: true,
                        }];
                    }

                    return [];
                },
                upsertMissingRow,
                deleteMissingRow: async () => undefined,
            }
        );

        expect(result.missingRowsUpserted).toBe(1);
        expect(result.confirmedUpserted).toBe(0);
        expect(result.policyUpserted).toBe(1);
        expect(result.skippedUnknownCount).toBe(0);
        expect(upsertMissingRow).toHaveBeenCalledTimes(1);
        expect(upsertMissingRow).toHaveBeenCalledWith(expect.objectContaining({
            evidenceMode: "policy",
            policyConfidence: "HIGH",
            policyScore: expect.any(Number),
            evidenceReason: expect.stringContaining("NOT_FOUND_IN_HOME_SEARCH"),
            evidencePayload: expect.objectContaining({
                queries: expect.any(Array),
                marketsChecked: expect.arrayContaining(["RU", "US"]),
                policyConfidence: "HIGH",
                bestMatchScore: expect.any(Object),
                matchedIds: expect.any(Object),
            }),
        }));
        expect(loggerMock.metric).toHaveBeenCalledWith(
            "policy_compare_signal_nonzero_count",
            1,
            expect.objectContaining({ provider: "youtube", market: "US" })
        );
    });

    test("E) does not index when RU is unknown and no compare or other-provider evidence", async () => {
        const upsertMissingRow = jest.fn(async () => undefined);
        const result = await runMissingRuIngestion(
            {
                daysBack: 7,
                homeMarket: "RU",
                compareMarkets: ["US", "GB", "DE"],
                maxCandidates: 100,
                dryRun: false,
                requestId: "policy-infer-no-evidence",
            },
            {
                fetchDbRecentCandidates: async () => ({
                    candidates: [{
                        seedSource: "db_recent",
                        canonicalId: "rel_policy_2",
                        provider: "youtube",
                        providerId: "yt_policy_2",
                        title: "No Evidence Track",
                        artist: "No Evidence Artist",
                        coverUrl: null,
                        releaseDate: new Date("2026-03-01T00:00:00.000Z"),
                        externalUrl: "https://www.youtube.com/watch?v=yt_policy_2",
                        discoveredAt: new Date("2026-03-10T00:00:00.000Z"),
                        releaseType: "track",
                    }],
                } as never),
                fetchDiscoveryFeedCandidates: async () => ({ candidates: [] } as never),
                fetchYouTubeSeedCandidates: async () => ({ candidates: [] } as never),
                fetchYandexSeedCandidates: async () => ({ candidates: [] } as never),
                fetchExistingVariants: async () => ([
                    {
                        provider: "youtube",
                        providerId: "yt_policy_2",
                        releaseItemId: "rel_policy_2",
                        updatedAt: new Date("2026-03-10T00:00:00.000Z"),
                        releaseItemUpdatedAt: new Date("2026-03-10T00:00:00.000Z"),
                    },
                ]),
                upsertCanonicalRelease: async () => "",
                fetchReleasesByIds: async () => ([
                    {
                        id: "rel_policy_2",
                        title: "No Evidence Track",
                        artist: "No Evidence Artist",
                        coverUrl: null,
                        release: new Date("2026-03-01T00:00:00.000Z"),
                        createdAt: new Date("2026-03-01T00:00:00.000Z"),
                        variants: [
                            {
                                sourceProvider: "youtube",
                                sourceId: "yt_policy_2",
                                provider: "youtube",
                                providerId: "yt_policy_2",
                            },
                        ],
                    },
                ] as never),
                fetchAvailabilityRows: async () => ([] as never),
                searchProviderVariants: async () => ([]),
                upsertMissingRow,
                deleteMissingRow: async () => undefined,
            }
        );

        expect(result.missingRowsUpserted).toBe(0);
        expect(result.confirmedUpserted).toBe(0);
        expect(result.policyUpserted).toBe(0);
        expect(result.skippedUnknownCount).toBe(1);
        expect(upsertMissingRow).not.toHaveBeenCalled();
    });

    test("F) filters synthetic candidates in production mode", async () => {
        const previousNodeEnv = process.env.NODE_ENV;
        mutableEnv.NODE_ENV = "production";

        try {
            const upsertCanonicalRelease = jest.fn(async () => "rel_synthetic");
            const upsertMissingRow = jest.fn(async () => undefined);

            const result = await runMissingRuIngestion(
                {
                    daysBack: 7,
                    homeMarket: "RU",
                    compareMarkets: ["US", "GB", "DE"],
                    maxCandidates: 100,
                    dryRun: false,
                    requestId: "synthetic-filter-prod",
                },
                {
                    fetchDbRecentCandidates: async () => ({
                        candidates: [{
                            seedSource: "db_recent",
                            provider: "youtube",
                            providerId: "yt_synth_1",
                            title: "Synthetic Fixture Track",
                            artist: "Test Artist",
                            coverUrl: null,
                            releaseDate: new Date("2026-03-01T00:00:00.000Z"),
                            externalUrl: "https://www.youtube.com/watch?v=yt_synth_1",
                            discoveredAt: new Date("2026-03-10T00:00:00.000Z"),
                            releaseType: "track",
                        }],
                    } as never),
                    fetchDiscoveryFeedCandidates: async () => ({ candidates: [] } as never),
                    fetchYouTubeSeedCandidates: async () => ({ candidates: [] } as never),
                    fetchYandexSeedCandidates: async () => ({ candidates: [] } as never),
                    fetchExistingVariants: async () => ([]),
                    upsertCanonicalRelease,
                    fetchReleasesByIds: async () => ([]),
                    fetchAvailabilityRows: async () => ([]),
                    upsertMissingRow,
                    deleteMissingRow: async () => undefined,
                }
            );

            expect(result.candidatesFetched).toBe(0);
            expect(result.filteredSyntheticCandidates).toBe(1);
            expect(upsertCanonicalRelease).not.toHaveBeenCalled();
            expect(upsertMissingRow).not.toHaveBeenCalled();
        } finally {
            mutableEnv.NODE_ENV = previousNodeEnv;
        }
    });

    test("G) policy confidence MEDIUM is computed and can be indexed when enabled", async () => {
        const previousIncludeMedium = process.env.MISSING_RU_POLICY_INCLUDE_MEDIUM;
        process.env.MISSING_RU_POLICY_INCLUDE_MEDIUM = "1";

        try {
            const upsertMissingRow = jest.fn(async () => undefined);
            const result = await runMissingRuIngestion(
                {
                    daysBack: 7,
                    homeMarket: "RU",
                    compareMarkets: ["US", "GB", "DE"],
                    maxCandidates: 20,
                    dryRun: false,
                    requestId: "policy-confidence-medium",
                },
                {
                    fetchDbRecentCandidates: async () => ({
                        candidates: [{
                            seedSource: "db_recent",
                            canonicalId: "rel_policy_medium_1",
                            provider: "youtube",
                            providerId: "yt_policy_medium_1",
                            title: "Medium Track",
                            artist: "Medium Artist",
                            coverUrl: null,
                            releaseDate: new Date("2026-03-01T00:00:00.000Z"),
                            externalUrl: "https://www.youtube.com/watch?v=yt_policy_medium_1",
                            discoveredAt: new Date("2026-03-10T00:00:00.000Z"),
                            releaseType: "track",
                        }],
                    } as never),
                    fetchDiscoveryFeedCandidates: async () => ({ candidates: [] } as never),
                    fetchYouTubeSeedCandidates: async () => ({ candidates: [] } as never),
                    fetchYandexSeedCandidates: async () => ({ candidates: [] } as never),
                    fetchExistingVariants: async () => ([
                        {
                            provider: "youtube",
                            providerId: "yt_policy_medium_1",
                            releaseItemId: "rel_policy_medium_1",
                            updatedAt: new Date("2026-03-10T00:00:00.000Z"),
                            releaseItemUpdatedAt: new Date("2026-03-10T00:00:00.000Z"),
                        },
                    ]),
                    upsertCanonicalRelease: async () => "",
                    fetchReleasesByIds: async () => ([
                        {
                            id: "rel_policy_medium_1",
                            title: "Medium Track",
                            artist: "Medium Artist",
                            coverUrl: null,
                            release: new Date("2026-03-01T00:00:00.000Z"),
                            createdAt: new Date("2026-03-01T00:00:00.000Z"),
                            variants: [
                                {
                                    sourceProvider: "youtube",
                                    sourceId: "yt_policy_medium_1",
                                    provider: "youtube",
                                    providerId: "yt_policy_medium_1",
                                },
                                {
                                    sourceProvider: "yandex",
                                    sourceId: "ya_support_1",
                                    provider: "yandex",
                                    providerId: "ya_support_1",
                                },
                            ],
                        },
                    ] as never),
                    fetchAvailabilityRows: async ({ pairs, markets }) => {
                        const rows: Array<{ provider: string; providerId: string; market: string; status: string; reason: string | null }> = [];
                        for (const pair of pairs) {
                            if (pair.provider !== "yandex") continue;
                            for (const market of markets) {
                                rows.push({
                                    provider: pair.provider,
                                    providerId: pair.providerId,
                                    market,
                                    status: "AVAILABLE",
                                    reason: "YANDEX_REGION_ALLOWED",
                                });
                            }
                        }
                        return rows;
                    },
                    searchProviderVariants: async ({ market }) => {
                        if (market === "RU") {
                            return [];
                        }

                        if (market === "US") {
                            return [{
                                sourceProvider: "youtube",
                                sourceId: "yt_policy_medium_1",
                                provider: "youtube",
                                providerId: "yt_policy_medium_1",
                                externalUrl: "https://www.youtube.com/watch?v=yt_policy_medium_1",
                                url: "https://www.youtube.com/watch?v=yt_policy_medium_1",
                                embedUrl: "https://www.youtube.com/embed/yt_policy_medium_1",
                                previewUrl: null,
                                previewKind: "NONE",
                                title: "Medium Track",
                                artist: "Medium Artist",
                                coverUrl: null,
                                releaseType: "track",
                                isPlayable: true,
                            }];
                        }

                        return [];
                    },
                    upsertMissingRow,
                    deleteMissingRow: async () => undefined,
                }
            );

            expect(result.missingRowsUpserted).toBe(1);
            expect(result.policyUpserted).toBe(1);
            expect(result.policyConfidenceBreakdown.MEDIUM).toBe(1);
            expect(upsertMissingRow).toHaveBeenCalledWith(expect.objectContaining({
                evidenceMode: "policy",
                policyConfidence: "MEDIUM",
                evidencePayload: expect.objectContaining({
                    policyConfidence: "MEDIUM",
                }),
            }));
        } finally {
            process.env.MISSING_RU_POLICY_INCLUDE_MEDIUM = previousIncludeMedium;
        }
    });

    test("H) policy HIGH uses YouTube availability fallback when compare search is empty", async () => {
        const upsertMissingRow = jest.fn(async () => undefined);
        const result = await runMissingRuIngestion(
            {
                daysBack: 7,
                homeMarket: "RU",
                compareMarkets: ["US", "GB", "DE"],
                maxCandidates: 20,
                dryRun: false,
                requestId: "policy-youtube-availability-fallback",
            },
            {
                fetchDbRecentCandidates: async () => ({
                    candidates: [{
                        seedSource: "db_recent",
                        canonicalId: "rel_policy_fallback_1",
                        provider: "youtube",
                        providerId: "yt_policy_fallback_1",
                        title: "Fallback Track",
                        artist: "Fallback Artist",
                        coverUrl: null,
                        releaseDate: new Date("2026-03-01T00:00:00.000Z"),
                        externalUrl: "https://www.youtube.com/watch?v=yt_policy_fallback_1",
                        discoveredAt: new Date("2026-03-10T00:00:00.000Z"),
                        releaseType: "track",
                    }],
                } as never),
                fetchDiscoveryFeedCandidates: async () => ({ candidates: [] } as never),
                fetchYouTubeSeedCandidates: async () => ({ candidates: [] } as never),
                fetchYandexSeedCandidates: async () => ({ candidates: [] } as never),
                fetchExistingVariants: async () => ([
                    {
                        provider: "youtube",
                        providerId: "yt_policy_fallback_1",
                        releaseItemId: "rel_policy_fallback_1",
                        updatedAt: new Date("2026-03-10T00:00:00.000Z"),
                        releaseItemUpdatedAt: new Date("2026-03-10T00:00:00.000Z"),
                    },
                    {
                        provider: "youtube",
                        providerId: "yt_policy_fallback_aux",
                        releaseItemId: "rel_policy_fallback_1",
                        updatedAt: new Date("2026-03-10T00:00:00.000Z"),
                        releaseItemUpdatedAt: new Date("2026-03-10T00:00:00.000Z"),
                    },
                ]),
                upsertCanonicalRelease: async () => "",
                fetchReleasesByIds: async () => ([
                    {
                        id: "rel_policy_fallback_1",
                        title: "Fallback Track",
                        artist: "Fallback Artist",
                        coverUrl: null,
                        release: new Date("2026-03-01T00:00:00.000Z"),
                        createdAt: new Date("2026-03-01T00:00:00.000Z"),
                        variants: [
                            {
                                sourceProvider: "youtube",
                                sourceId: "yt_policy_fallback_1",
                                provider: "youtube",
                                providerId: "yt_policy_fallback_1",
                            },
                            {
                                sourceProvider: "youtube",
                                sourceId: "yt_policy_fallback_aux",
                                provider: "youtube",
                                providerId: "yt_policy_fallback_aux",
                            },
                        ],
                    },
                ] as never),
                fetchAvailabilityRows: async () => ([
                    {
                        provider: "youtube",
                        providerId: "yt_policy_fallback_1",
                        market: "RU",
                        status: "UNAVAILABLE",
                        reason: "YOUTUBE_REGION_BLOCKED",
                    },
                    {
                        provider: "youtube",
                        providerId: "yt_policy_fallback_aux",
                        market: "RU",
                        status: "UNKNOWN",
                        reason: "YOUTUBE_MARKET_AVAILABILITY_UNKNOWN",
                    },
                    {
                        provider: "youtube",
                        providerId: "yt_policy_fallback_1",
                        market: "US",
                        status: "AVAILABLE",
                        reason: "YOUTUBE_REGION_ALLOWED",
                    },
                    {
                        provider: "youtube",
                        providerId: "yt_policy_fallback_1",
                        market: "GB",
                        status: "AVAILABLE",
                        reason: "YOUTUBE_REGION_ALLOWED",
                    },
                ] as never),
                searchProviderVariants: async () => ([]),
                upsertMissingRow,
                deleteMissingRow: async () => undefined,
            }
        );

        expect(result.missingRowsUpserted).toBe(1);
        expect(result.policyUpserted).toBe(1);
        expect(upsertMissingRow).toHaveBeenCalledWith(expect.objectContaining({
            evidenceMode: "policy",
            policyConfidence: "HIGH",
        }));
        expect(loggerMock.metric).toHaveBeenCalledWith(
            "policy_compare_signal_nonzero_count",
            1,
            expect.objectContaining({ provider: "youtube", market: "US" })
        );
    });

    test("I) yandex policy is skipped with compare not supported when provider policy is enabled", async () => {
        process.env.MISSING_RU_POLICY_ENABLE_YANDEX = "1";
        const upsertMissingRow = jest.fn(async () => undefined);

        const result = await runMissingRuIngestion(
            {
                daysBack: 7,
                homeMarket: "RU",
                compareMarkets: ["US", "GB", "DE"],
                maxCandidates: 20,
                dryRun: false,
                requestId: "policy-yandex-not-supported",
            },
            {
                fetchDbRecentCandidates: async () => ({
                    candidates: [{
                        seedSource: "db_recent",
                        canonicalId: "rel_policy_yandex_1",
                        provider: "yandex",
                        providerId: "ya_policy_1",
                        title: "Yandex Track",
                        artist: "Yandex Artist",
                        coverUrl: null,
                        releaseDate: new Date("2026-03-01T00:00:00.000Z"),
                        externalUrl: "https://music.yandex.ru/track/ya_policy_1",
                        discoveredAt: new Date("2026-03-10T00:00:00.000Z"),
                        releaseType: "track",
                    }],
                } as never),
                fetchDiscoveryFeedCandidates: async () => ({ candidates: [] } as never),
                fetchYouTubeSeedCandidates: async () => ({ candidates: [] } as never),
                fetchYandexSeedCandidates: async () => ({ candidates: [] } as never),
                fetchExistingVariants: async () => ([
                    {
                        provider: "yandex",
                        providerId: "ya_policy_1",
                        releaseItemId: "rel_policy_yandex_1",
                        updatedAt: new Date("2026-03-10T00:00:00.000Z"),
                        releaseItemUpdatedAt: new Date("2026-03-10T00:00:00.000Z"),
                    },
                ]),
                upsertCanonicalRelease: async () => "",
                fetchReleasesByIds: async () => ([
                    {
                        id: "rel_policy_yandex_1",
                        title: "Yandex Track",
                        artist: "Yandex Artist",
                        coverUrl: null,
                        release: new Date("2026-03-01T00:00:00.000Z"),
                        createdAt: new Date("2026-03-01T00:00:00.000Z"),
                        variants: [
                            {
                                sourceProvider: "yandex",
                                sourceId: "ya_policy_1",
                                provider: "yandex",
                                providerId: "ya_policy_1",
                            },
                        ],
                    },
                ] as never),
                fetchAvailabilityRows: async () => ([] as never),
                searchProviderVariants: async () => ([]),
                upsertMissingRow,
                deleteMissingRow: async () => undefined,
            }
        );

        expect(result.policyUpserted).toBe(0);
        expect(result.missingRowsUpserted).toBe(0);
        expect(result.skippedUnknownCount).toBe(1);
        expect(upsertMissingRow).not.toHaveBeenCalled();
        expect(loggerMock.info).toHaveBeenCalledWith(
            "Missing RU ingestion policy sample",
            expect.objectContaining({
                provider: "yandex",
                reason: "POLICY_COMPARE_NOT_SUPPORTED",
                indexed: false,
            })
        );
    });

    test("J) provider policy flag disables policy inference for youtube", async () => {
        process.env.MISSING_RU_POLICY_ENABLE_YOUTUBE = "0";
        const upsertMissingRow = jest.fn(async () => undefined);

        const result = await runMissingRuIngestion(
            {
                daysBack: 7,
                homeMarket: "RU",
                compareMarkets: ["US", "GB", "DE"],
                maxCandidates: 20,
                dryRun: false,
                requestId: "policy-provider-disabled-youtube",
            },
            {
                fetchDbRecentCandidates: async () => ({
                    candidates: [{
                        seedSource: "db_recent",
                        canonicalId: "rel_policy_disabled_1",
                        provider: "youtube",
                        providerId: "yt_policy_disabled_1",
                        title: "Disabled Track",
                        artist: "Disabled Artist",
                        coverUrl: null,
                        releaseDate: new Date("2026-03-01T00:00:00.000Z"),
                        externalUrl: "https://www.youtube.com/watch?v=yt_policy_disabled_1",
                        discoveredAt: new Date("2026-03-10T00:00:00.000Z"),
                        releaseType: "track",
                    }],
                } as never),
                fetchDiscoveryFeedCandidates: async () => ({ candidates: [] } as never),
                fetchYouTubeSeedCandidates: async () => ({ candidates: [] } as never),
                fetchYandexSeedCandidates: async () => ({ candidates: [] } as never),
                fetchExistingVariants: async () => ([
                    {
                        provider: "youtube",
                        providerId: "yt_policy_disabled_1",
                        releaseItemId: "rel_policy_disabled_1",
                        updatedAt: new Date("2026-03-10T00:00:00.000Z"),
                        releaseItemUpdatedAt: new Date("2026-03-10T00:00:00.000Z"),
                    },
                ]),
                upsertCanonicalRelease: async () => "",
                fetchReleasesByIds: async () => ([
                    {
                        id: "rel_policy_disabled_1",
                        title: "Disabled Track",
                        artist: "Disabled Artist",
                        coverUrl: null,
                        release: new Date("2026-03-01T00:00:00.000Z"),
                        createdAt: new Date("2026-03-01T00:00:00.000Z"),
                        variants: [
                            {
                                sourceProvider: "youtube",
                                sourceId: "yt_policy_disabled_1",
                                provider: "youtube",
                                providerId: "yt_policy_disabled_1",
                            },
                        ],
                    },
                ] as never),
                fetchAvailabilityRows: async () => ([] as never),
                searchProviderVariants: async () => ([
                    {
                        sourceProvider: "youtube",
                        sourceId: "yt_policy_disabled_1",
                        provider: "youtube",
                        providerId: "yt_policy_disabled_1",
                        externalUrl: "https://www.youtube.com/watch?v=yt_policy_disabled_1",
                        url: "https://www.youtube.com/watch?v=yt_policy_disabled_1",
                        embedUrl: "https://www.youtube.com/embed/yt_policy_disabled_1",
                        previewUrl: null,
                        previewKind: "NONE",
                        title: "Disabled Track",
                        artist: "Disabled Artist",
                        coverUrl: null,
                        releaseType: "track",
                        isPlayable: true,
                    },
                ]),
                upsertMissingRow,
                deleteMissingRow: async () => undefined,
            }
        );

        expect(result.policyUpserted).toBe(0);
        expect(result.missingRowsUpserted).toBe(0);
        expect(result.skippedUnknownCount).toBe(1);
        expect(upsertMissingRow).not.toHaveBeenCalled();
        expect(loggerMock.info).toHaveBeenCalledWith(
            "Missing RU ingestion policy sample",
            expect.objectContaining({
                provider: "youtube",
                reason: "POLICY_PROVIDER_DISABLED",
                indexed: false,
            })
        );
    });
});
