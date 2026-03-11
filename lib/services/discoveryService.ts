import { getAppleCharts, searchTracks as searchAppleTracks } from "@/lib/integrations/apple";
import { deduplicateVariants } from "@/lib/pipeline/dedupe";
import { upsertReleaseItem } from "@/lib/releaseStore";
import { redis } from "@/lib/redis";
import { searchTracks as searchSpotifyTracks } from "@/lib/integrations/spotify";
import { searchYouTubeVideos } from "@/lib/integrations/youtube";
import { searchTracks as searchYandexTracks } from "@/lib/integrations/yandex";
import { prisma } from "@/lib/prisma";
import { ReleaseItem } from "@/lib/contracts/domain";
import { normalizedToReleaseVariant, prismaReleaseToDomain } from "@/lib/services/variantMapper";
import { enqueueCatalogIngest } from "@/lib/services/queueService";
import { buildAvailabilityMatrix, summarizeAvailability } from "@/lib/services/availabilityService";
import { logger } from "@/lib/observability/logger";

async function dedupeToReleaseItems(input: ReturnType<typeof deduplicateVariants>["items"]): Promise<ReleaseItem[]> {
    const releases: ReleaseItem[] = [];

    for (const item of input) {
        const persistentId = await upsertReleaseItem(item).catch(() => item.id);
        releases.push({
            id: persistentId,
            canonicalTitle: item.canonicalTitle,
            canonicalArtist: item.canonicalArtist,
            coverUrl: item.coverUrl,
            variants: item.variants.map(normalizedToReleaseVariant),
        });
    }

    return releases;
}

export async function getChartsReleases(limit = 30): Promise<ReleaseItem[]> {
    void enqueueCatalogIngest({ source: "charts", market: "US" });

    const cacheKey = `discovery:charts:v2:${limit}`;
    const cached = await redis.get(cacheKey);
    if (cached) return JSON.parse(cached) as ReleaseItem[];

    let rawCharts = [] as Awaited<ReturnType<typeof searchSpotifyTracks>>;
    try {
        rawCharts = await getAppleCharts("us", limit);
        if (rawCharts.length === 0) throw new Error("Apple returned empty charts");
    } catch {
        // Fallback to Spotify top hits when Apple Music is disabled
        console.warn("Falling back to Spotify top hits for charts");
        rawCharts = await searchSpotifyTracks("top hits 2026", limit).catch(() => []);
    }

    if (rawCharts.length === 0) {
        console.warn("Falling back to YouTube top hits for charts");
        rawCharts = await searchYouTubeVideos({
            query: "top hits 2026",
            limit,
            types: ["track"],
        }).catch(() => []);
    }

    if (rawCharts.length === 0) {
        console.warn("Falling back to Yandex top hits for charts");
        rawCharts = await searchYandexTracks("топ хиты 2026", limit).catch(() => []);
    }

    const { items } = deduplicateVariants(rawCharts);
    const releases = await dedupeToReleaseItems(items);

    await redis.setex(cacheKey, 3600, JSON.stringify(releases));

    return releases;
}

export async function getNewReleases(limit = 20): Promise<ReleaseItem[]> {
    void enqueueCatalogIngest({ source: "new", market: "US" });

    const cacheKey = `discovery:new:v2:${limit}`;
    const cached = await redis.get(cacheKey);
    if (cached) return JSON.parse(cached) as ReleaseItem[];

    const resolved = await Promise.all([
        searchSpotifyTracks("tag:new", limit).catch(() => []),
        searchAppleTracks("new release", "us", limit).catch(() => []),
    ]);
    let variants = resolved.flat();

    if (variants.length === 0) {
        console.warn("Falling back to YouTube/Yandex new releases feed");
        const fallback = await Promise.all([
            searchYouTubeVideos({
                query: "new music releases 2026",
                limit,
                types: ["track"],
            }).catch(() => []),
            searchYandexTracks("новые релизы", limit).catch(() => []),
        ]);
        variants = fallback.flat();
    }

    const { items } = deduplicateVariants(variants);
    const releases = (await dedupeToReleaseItems(items)).slice(0, limit);

    await redis.setex(cacheKey, 1800, JSON.stringify(releases));

    return releases;
}

export async function getHotReleases(limit = 20): Promise<ReleaseItem[]> {
    const cacheKey = `discovery:hot:v2:${limit}`;
    const cached = await redis.get(cacheKey);
    if (cached) return JSON.parse(cached) as ReleaseItem[];

    try {
        const charts = await getChartsReleases(limit);
        if (charts.length > 0) {
            await redis.setex(cacheKey, 1800, JSON.stringify(charts));
            return charts;
        }
    } catch {
        // fallback below
    }

    try {
        const trending = await prisma.playHistory.groupBy({
            by: ["releaseItemId"],
            _count: { releaseItemId: true },
            orderBy: { _count: { releaseItemId: "desc" } },
            take: limit,
        });

        const ids = trending.map((row) => row.releaseItemId);
        const items = await prisma.releaseItem.findMany({
            where: { id: { in: ids } },
            include: { variants: true },
        });

        const mapped = items.map(prismaReleaseToDomain);
        await redis.setex(cacheKey, 1800, JSON.stringify(mapped));
        return mapped;
    } catch {
        // Graceful degradation when PostgreSQL is not responsive
        return await getNewReleases(limit);
    }
}

export async function getForYouReleases(userId: string, limit = 20): Promise<{ coldStart: boolean; results: ReleaseItem[] }> {
    void enqueueCatalogIngest({ source: "for_you", market: "US" });

    const cacheKey = `discovery:foryou:v2:${userId}:${limit}`;
    const cached = await redis.get(cacheKey);
    if (cached) return JSON.parse(cached) as { coldStart: boolean; results: ReleaseItem[] };

    let likes: Array<{ releaseItem: { artist: string; title: string } }> = [];
    let history: Array<{ releaseItem: { artist: string } }> = [];

    try {
        likes = await prisma.like.findMany({
            where: { userId },
            include: { releaseItem: true },
            take: 50,
            orderBy: { createdAt: "desc" },
        });

        history = await prisma.playHistory.findMany({
            where: { userId },
            include: { releaseItem: true },
            take: 50,
            orderBy: { playedAt: "desc" },
        });
    } catch {
        // DB gracefully failing, act like cold start
        const cold = { coldStart: true, results: [] as ReleaseItem[] };
        return cold;
    }

    const artistCounts = new Map<string, number>();

    likes.forEach((like) => {
        artistCounts.set(like.releaseItem.artist, (artistCounts.get(like.releaseItem.artist) ?? 0) + 2);
    });

    history.forEach((entry) => {
        artistCounts.set(entry.releaseItem.artist, (artistCounts.get(entry.releaseItem.artist) ?? 0) + 1);
    });

    const topArtists = Array.from(artistCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([artist]) => artist);

    if (topArtists.length === 0) {
        const cold = { coldStart: true, results: [] as ReleaseItem[] };
        await redis.setex(cacheKey, 900, JSON.stringify(cold));
        return cold;
    }

    const resolved = await Promise.all(topArtists.flatMap((artist) => [
        searchSpotifyTracks(`${artist} new`, 5).catch(() => []),
        searchAppleTracks(`${artist} new`, "us", 5).catch(() => []),
    ]));

    const { items } = deduplicateVariants(resolved.flat());
    const likedTitles = new Set(likes.map((like) => like.releaseItem.title.toLowerCase()));
    const filtered = items.filter((item) => !likedTitles.has(item.canonicalTitle.toLowerCase()));

    const response = {
        coldStart: false,
        results: (await dedupeToReleaseItems(filtered)).slice(0, limit),
    };

    await redis.setex(cacheKey, 3600, JSON.stringify(response));
    return response;
}

export async function getMissingInMarketFeed(input: {
    homeMarket: string;
    limit: number;
    cursor?: string;
}) {
    try {
        const rows = await prisma.$queryRaw<Array<{
            releaseItemId: string;
            homeMarket: string;
            score: number;
            updatedAt: Date;
        }>>`
            SELECT "releaseItemId", "homeMarket", score, "updatedAt"
            FROM "MissingInMarket"
            WHERE "homeMarket" = ${input.homeMarket}
            ORDER BY score DESC, "updatedAt" DESC
            LIMIT ${input.limit}
        `;

        const nextCursor = rows.length === input.limit
            ? rows[rows.length - 1]?.updatedAt.toISOString()
            : undefined;

        return {
            cursor: nextCursor,
            results: rows.map((row) => ({
                releaseItemId: row.releaseItemId,
                homeMarket: row.homeMarket,
                score: row.score,
            })),
        };
    } catch (error) {
        logger.error("Failed to load discovery missing feed", error, {
            homeMarket: input.homeMarket,
            limit: input.limit,
        });
        return { cursor: undefined, results: [] };
    }
}

export async function getOutsideHomeNewFeed(input: {
    homeMarket: string;
    limit: number;
    cursor?: string;
}) {
    const releases = await getNewReleases(input.limit * 2);
    const compareMarkets = ["US", "GB", "DE"];
    const enriched: ReleaseItem[] = [];

    for (const release of releases) {
        const matrix = await buildAvailabilityMatrix({
            releaseItemId: release.id,
            markets: [input.homeMarket, ...compareMarkets],
        });

        const summary = summarizeAvailability({
            homeMarket: input.homeMarket,
            compareMarkets,
            matrix,
        });

        enriched.push({
            ...release,
            availabilitySummary: {
                homeMarket: input.homeMarket,
                homeStatus: summary.homeStatus,
                availableIn: summary.availableIn,
                unavailableIn: summary.unavailableIn,
            },
        });
    }

    const filtered = enriched.filter((release) =>
        release.availabilitySummary?.homeStatus === "UNAVAILABLE"
        && (release.availabilitySummary.availableIn.length ?? 0) > 0
    );

    return {
        cursor: filtered.length > input.limit ? String(Date.now()) : undefined,
        results: filtered.slice(0, input.limit),
    };
}
