import { NextResponse } from "next/server";
import { authorizeCronRequest } from "@/lib/api/cronAuth";
import { popQueuePayload, QUEUE_KEYS } from "@/lib/services/queueService";
import { buildAvailabilityMatrix, summarizeAvailability } from "@/lib/services/availabilityService";
import { resolveStream } from "@/lib/services/streamResolverService";
import { prisma } from "@/lib/prisma";

export const maxDuration = 60;
const DEFAULT_HOME_MARKET = "RU";
const DEFAULT_COMPARE_MARKETS = ["US", "GB", "DE"] as const;
const DEFAULT_REFRESH_LIMIT = 200;
const MAX_REFRESH_LIMIT = 1000;

function parsePositiveInt(value: string | undefined, fallback: number, cap: number): number {
    if (!value) return fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.min(Math.floor(parsed), cap);
}

async function upsertOrDeleteMissingInMarket(input: {
    releaseItemId: string;
    homeMarket: string;
    shouldExist: boolean;
    score?: number;
}) {
    if (input.shouldExist) {
        await prisma.$executeRaw`
            INSERT INTO "MissingInMarket"
            (id, "releaseItemId", "homeMarket", "firstSeenAt", "lastSeenAt", score, "createdAt", "updatedAt")
            VALUES
            (${crypto.randomUUID()}, ${input.releaseItemId}, ${input.homeMarket}, NOW(), NOW(), ${input.score ?? 0.9}, NOW(), NOW())
            ON CONFLICT ("releaseItemId", "homeMarket")
            DO UPDATE SET
                score = EXCLUDED.score,
                "lastSeenAt" = NOW(),
                "updatedAt" = NOW()
        `.catch(() => undefined);
        return;
    }

    await prisma.$executeRaw`
        DELETE FROM "MissingInMarket"
        WHERE "releaseItemId" = ${input.releaseItemId}
            AND "homeMarket" = ${input.homeMarket}
    `.catch(() => undefined);
}

async function evaluateMissingSignal(input: {
    releaseItemId: string;
    homeMarket: string;
    compareMarkets: string[];
}) {
    const matrix = await buildAvailabilityMatrix({
        releaseItemId: input.releaseItemId,
        markets: [input.homeMarket, ...input.compareMarkets],
    });

    const summary = summarizeAvailability({
        homeMarket: input.homeMarket,
        compareMarkets: input.compareMarkets,
        matrix,
    });

    return summary.homeStatus === "UNAVAILABLE" && summary.availableIn.length > 0;
}

async function processMissingDiffQueue(max = 25) {
    let processed = 0;

    for (let i = 0; i < max; i++) {
        const payload = await popQueuePayload<{
            releaseItemId: string;
            homeMarket: string;
            compareMarkets: string[];
        }>(QUEUE_KEYS.missingDiff);

        if (!payload) break;

        const shouldExist = await evaluateMissingSignal({
            releaseItemId: payload.releaseItemId,
            homeMarket: payload.homeMarket,
            compareMarkets: payload.compareMarkets,
        });
        await upsertOrDeleteMissingInMarket({
            releaseItemId: payload.releaseItemId,
            homeMarket: payload.homeMarket,
            shouldExist,
            score: 0.9,
        });

        processed++;
    }

    return processed;
}

async function refreshMissingInMarketSnapshot(limit: number) {
    const rows = await prisma.releaseItem.findMany({
        orderBy: [{ updatedAt: "desc" }],
        take: limit,
        select: { id: true },
    });

    let scanned = 0;
    let upserts = 0;
    let deletes = 0;

    for (const row of rows) {
        const shouldExist = await evaluateMissingSignal({
            releaseItemId: row.id,
            homeMarket: DEFAULT_HOME_MARKET,
            compareMarkets: [...DEFAULT_COMPARE_MARKETS],
        });

        await upsertOrDeleteMissingInMarket({
            releaseItemId: row.id,
            homeMarket: DEFAULT_HOME_MARKET,
            shouldExist,
            score: 0.85,
        });

        if (shouldExist) {
            upserts++;
        } else {
            deletes++;
        }
        scanned++;
    }

    return { scanned, upserts, deletes };
}

async function processWarmupQueue(max = 25) {
    let processed = 0;

    for (let i = 0; i < max; i++) {
        const payload = await popQueuePayload<{
            releaseItemId: string;
            preferredProviders: Array<"youtube" | "vk" | "telegram" | "soundcloud">;
        }>(QUEUE_KEYS.streamResolveWarmup);

        if (!payload) break;

        await resolveStream({
            releaseItemId: payload.releaseItemId,
            preferredProviders: payload.preferredProviders,
        }).catch(() => undefined);

        processed++;
    }

    return processed;
}

async function processCatalogQueue(max = 50) {
    let processed = 0;

    for (let i = 0; i < max; i++) {
        const payload = await popQueuePayload<Record<string, unknown>>(QUEUE_KEYS.catalogIngest);
        if (!payload) break;
        processed++;
    }

    return processed;
}

export async function GET(req: Request) {
    const authError = authorizeCronRequest(req);
    if (authError) {
        return authError;
    }

    const { searchParams } = new URL(req.url);

    try {
        const refreshEnabled = process.env.MISSING_RU_REFRESH_ENABLED !== "0";
        const refreshLimitOverride = searchParams.get("refreshLimit") ?? undefined;
        const refreshLimit = parsePositiveInt(
            refreshLimitOverride ?? process.env.MISSING_RU_REFRESH_LIMIT,
            DEFAULT_REFRESH_LIMIT,
            MAX_REFRESH_LIMIT
        );

        const [catalog, missing, warmup] = await Promise.all([
            processCatalogQueue(50),
            processMissingDiffQueue(25),
            processWarmupQueue(25),
        ]);
        const refresh = refreshEnabled
            ? await refreshMissingInMarketSnapshot(refreshLimit)
            : { scanned: 0, upserts: 0, deletes: 0 };

        return NextResponse.json({
            success: true,
            processed: {
                catalog,
                missing,
                warmup,
            },
            refreshed: refresh,
        });
    } catch (error) {
        console.error("Pipeline cron failed", error);
        return NextResponse.json({ success: false, message: "INTERNAL_ERROR" }, { status: 500 });
    }
}
