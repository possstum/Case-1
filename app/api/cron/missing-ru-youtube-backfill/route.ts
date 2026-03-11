import { NextResponse } from "next/server";
import { authorizeCronRequest } from "@/lib/api/cronAuth";
import { prisma } from "@/lib/prisma";
import { redis } from "@/lib/redis";
import { getYouTubeApiKey } from "@/lib/config/runtimeEnv";
import { logger } from "@/lib/observability/logger";

const CURSOR_KEY = "missing_ru_yt_backfill_cursor";
const MARKETS = ["RU", "US", "GB", "DE"] as const;
const DEFAULT_BATCH_SIZE = 50;
const DEFAULT_MAX_IDS_PER_RUN = 300;
const MAX_BATCH_SIZE = 50;
const MAX_IDS_CAP = 2_000;

export const maxDuration = 60;
export const dynamic = "force-dynamic";

type YouTubeVideoContentDetailsResponse = {
    items?: Array<{
        id: string;
        contentDetails?: {
            regionRestriction?: {
                blocked?: string[];
                allowed?: string[];
            };
        };
    }>;
};

function parsePositiveIntEnv(raw: string | undefined, fallback: number, max: number): number {
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.min(Math.floor(parsed), max);
}

function toStatus(input: {
    market: string;
    blocked: Set<string>;
    allowed: Set<string> | null;
}): { status: "AVAILABLE" | "UNAVAILABLE"; reason: string } {
    if (input.blocked.has(input.market)) {
        return { status: "UNAVAILABLE", reason: "YOUTUBE_REGION_BLOCKED" };
    }

    if (input.allowed && input.allowed.size > 0 && !input.allowed.has(input.market)) {
        return { status: "UNAVAILABLE", reason: "YOUTUBE_REGION_NOT_ALLOWED" };
    }

    if (input.allowed && input.allowed.size > 0) {
        return { status: "AVAILABLE", reason: "YOUTUBE_REGION_ALLOWED" };
    }

    return { status: "AVAILABLE", reason: "YOUTUBE_NO_REGION_RESTRICTION" };
}

async function sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchVideosWithRetry(url: string, retries = 2): Promise<YouTubeVideoContentDetailsResponse | null> {
    for (let attempt = 0; attempt <= retries; attempt++) {
        const response = await fetch(url, { cache: "no-store" });
        if (response.ok) {
            return await response.json() as YouTubeVideoContentDetailsResponse;
        }

        const transient = response.status === 429 || response.status >= 500;
        if (!transient || attempt === retries) {
            logger.warn("Missing RU YouTube backfill batch failed", {
                status: response.status,
                attempt,
            });
            return null;
        }

        const waitMs = 250 * (2 ** attempt);
        await sleep(waitMs);
    }

    return null;
}

async function getYouTubeProviderIds(): Promise<string[]> {
    const rows = await prisma.releaseSourceVariant.findMany({
        where: {
            OR: [
                { provider: "youtube" },
                { sourceProvider: "youtube" },
            ],
        },
        select: {
            providerId: true,
            sourceId: true,
        },
    });

    return Array.from(
        new Set(rows.map((row) => row.providerId ?? row.sourceId).filter((value): value is string => Boolean(value)))
    ).sort((left, right) => left.localeCompare(right));
}

async function backfillYouTubeAvailability(input: {
    apiKey: string;
    batchSize: number;
    maxIdsPerRun: number;
}) {
    const allIds = await getYouTubeProviderIds();
    if (allIds.length === 0) {
        await redis.set(CURSOR_KEY, "0");
        return {
            totalProviderIds: 0,
            processedIds: 0,
            upserts: 0,
            failedBatches: 0,
            cursorStart: 0,
            nextCursor: 0,
            batches: 0,
        };
    }

    const rawCursor = await redis.get(CURSOR_KEY);
    const parsedCursor = Number(rawCursor ?? "0");
    const cursorStart = Number.isFinite(parsedCursor) && parsedCursor >= 0
        ? Math.floor(parsedCursor) % allIds.length
        : 0;

    const processCount = Math.min(input.maxIdsPerRun, allIds.length);
    const idsToProcess = Array.from({ length: processCount }, (_, index) => {
        const pointer = (cursorStart + index) % allIds.length;
        return allIds[pointer];
    });

    let processedIds = 0;
    let upserts = 0;
    let failedBatches = 0;
    let batches = 0;

    for (let i = 0; i < idsToProcess.length; i += input.batchSize) {
        const batch = idsToProcess.slice(i, i + input.batchSize);
        batches++;

        const url = new URL("https://www.googleapis.com/youtube/v3/videos");
        url.searchParams.set("part", "contentDetails");
        url.searchParams.set("id", batch.join(","));
        url.searchParams.set("key", input.apiKey);

        const payload = await fetchVideosWithRetry(url.toString(), 2);
        if (!payload) {
            failedBatches++;
            processedIds += batch.length;
            continue;
        }

        const payloadMap = new Map((payload.items ?? []).map((item) => [item.id, item]));
        for (const providerId of batch) {
            const item = payloadMap.get(providerId);
            if (!item) {
                processedIds++;
                continue;
            }

            const restriction = item.contentDetails?.regionRestriction;
            const blocked = new Set((restriction?.blocked ?? []).map((code) => code.toUpperCase()));
            const allowed = restriction?.allowed ? new Set(restriction.allowed.map((code) => code.toUpperCase())) : null;

            for (const market of MARKETS) {
                const status = toStatus({ market, blocked, allowed });
                await prisma.availabilityCache.upsert({
                    where: {
                        provider_providerId_market: {
                            provider: "youtube",
                            providerId,
                            market,
                        },
                    },
                    update: {
                        status: status.status,
                        source: "network",
                        reason: status.reason,
                        checkedAt: new Date(),
                    },
                    create: {
                        provider: "youtube",
                        providerId,
                        market,
                        status: status.status,
                        source: "network",
                        reason: status.reason,
                        checkedAt: new Date(),
                    },
                });
                upserts++;
            }

            processedIds++;
        }
    }

    const nextCursor = (cursorStart + processedIds) % allIds.length;
    await redis.set(CURSOR_KEY, String(nextCursor));

    return {
        totalProviderIds: allIds.length,
        processedIds,
        upserts,
        failedBatches,
        cursorStart,
        nextCursor,
        batches,
    };
}

export async function GET(req: Request) {
    const authError = authorizeCronRequest(req);
    if (authError) {
        return authError;
    }

    const apiKey = getYouTubeApiKey();
    if (!apiKey) {
        return NextResponse.json({
            success: false,
            message: "MISSING_YOUTUBE_API_KEY",
        }, { status: 503 });
    }

    const batchSize = parsePositiveIntEnv(process.env.MISSING_RU_YT_BACKFILL_BATCH_SIZE, DEFAULT_BATCH_SIZE, MAX_BATCH_SIZE);
    const maxIdsPerRun = parsePositiveIntEnv(process.env.MISSING_RU_YT_BACKFILL_MAX_IDS_PER_RUN, DEFAULT_MAX_IDS_PER_RUN, MAX_IDS_CAP);

    try {
        const result = await backfillYouTubeAvailability({
            apiKey,
            batchSize,
            maxIdsPerRun,
        });

        logger.info("Missing RU YouTube backfill completed", {
            batchSize,
            maxIdsPerRun,
            ...result,
        });

        return NextResponse.json({
            success: true,
            batchSize,
            maxIdsPerRun,
            ...result,
        });
    } catch (error) {
        logger.error("Missing RU YouTube backfill failed", error, {
            batchSize,
            maxIdsPerRun,
        });
        return NextResponse.json({
            success: false,
            message: "INTERNAL_ERROR",
        }, { status: 500 });
    }
}
