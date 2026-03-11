import { NextResponse } from "next/server";
import { z } from "zod";

import { authorizeCronRequest } from "@/lib/api/cronAuth";
import { logger } from "@/lib/observability/logger";
import { runMissingRuGc } from "@/lib/services/missingRuGcService";
import { runMissingRuIngestion } from "@/lib/services/missingRuIngestionService";
import { runTracklistMissingBackfill } from "@/lib/services/tracklistMissingService";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DEFAULT_COMPARE_MARKETS = ["US", "GB", "DE"];
const TRACKLIST_MODES = ["full", "index_only", "tracklist_refresh_only", "tracklist_compute_only", "gc"] as const;

type IngestCronMode = (typeof TRACKLIST_MODES)[number];

const querySchema = z.object({
    mode: z.enum(TRACKLIST_MODES).default("full"),
    daysBack: z.coerce.number().min(1).max(30).default(7),
    homeMarket: z.string().optional().transform((value) => {
        const normalized = (value ?? "RU").trim().toUpperCase();
        return normalized.length === 2 ? normalized : "RU";
    }),
    compareMarkets: z.string().optional().transform((value) => {
        const raw = (value ?? DEFAULT_COMPARE_MARKETS.join(","))
            .split(",")
            .map((market) => market.trim().toUpperCase())
            .filter((market) => market.length === 2);

        const deduped = Array.from(new Set(raw));
        return deduped.length > 0 ? deduped : [...DEFAULT_COMPARE_MARKETS];
    }),
    maxCandidates: z.coerce.number().min(1).max(5000).default(500),
    maxPerSeed: z.coerce.number().min(1).max(5000).optional(),
    youtubeSeedConcurrency: z.coerce.number().min(1).max(6).optional(),
    tracklistLimit: z.coerce.number().min(1).max(200).default(20),
    snapshotKeep: z.coerce.number().min(1).max(5).default(2),
    snapshotMaxAgeDays: z.coerce.number().min(1).max(365).default(60),
    mbCacheMaxAgeDays: z.coerce.number().min(1).max(365).default(30),
    dryRun: z.preprocess((value) => {
        if (typeof value === "boolean") return value;
        if (typeof value === "string") {
            const normalized = value.trim().toLowerCase();
            if (["1", "true", "yes", "on"].includes(normalized)) return true;
            if (["0", "false", "no", "off", ""].includes(normalized)) return false;
        }

        return value;
    }, z.boolean()).default(false),
});

function emptyTracklistBackfill(input: {
    homeMarket: string;
    limit: number;
    mode: IngestCronMode;
}) {
    return {
        homeMarket: input.homeMarket,
        mode: input.mode === "tracklist_compute_only" || input.mode === "tracklist_refresh_only"
            ? input.mode
            : "full",
        limit: input.limit,
        cursor: null,
        processedReleases: 0,
        tracklistSnapshotsFetched: 0,
        missingTracksComputed: 0,
        mbCacheHit: 0,
        mbCacheMiss: 0,
        mbRateLimitedCount: 0,
        yandexTracklistFetchFailCount: 0,
        missingTracksNotSupportedCount: 0,
        skippedReleases: 0,
        durationMs: 0,
    };
}

export async function GET(req: Request) {
    const requestId = crypto.randomUUID();

    const authError = authorizeCronRequest(req);
    if (authError) {
        return authError;
    }

    const { searchParams } = new URL(req.url);
    const parsed = querySchema.safeParse(Object.fromEntries(searchParams));

    if (!parsed.success) {
        logger.warn("Missing RU ingestion validation failed", {
            requestId,
            errors: parsed.error.format(),
        });

        return NextResponse.json(
            {
                success: false,
                requestId,
                message: "VALIDATION_ERROR",
                errors: parsed.error.format(),
            },
            { status: 400 }
        );
    }

    try {
        const {
            tracklistLimit,
            mode,
            snapshotKeep,
            snapshotMaxAgeDays,
            mbCacheMaxAgeDays,
            ...ingestionInput
        } = parsed.data;

        if (mode === "gc") {
            const gc = await runMissingRuGc({
                requestId,
                snapshotKeep,
                snapshotMaxAgeDays,
                mbCacheMaxAgeDays,
                dryRun: parsed.data.dryRun,
            });

            return NextResponse.json({
                success: true,
                requestId,
                mode,
                snapshotsDeleted: gc.snapshotsDeleted,
                snapshotsDeduped: gc.snapshotsDeduped,
                mbCacheDeleted: gc.mbCacheDeleted,
                durationMs: gc.durationMs,
                gc: {
                    snapshotsDeleted: gc.snapshotsDeleted,
                    snapshotsDeduped: gc.snapshotsDeduped,
                    mbCacheDeleted: gc.mbCacheDeleted,
                    durationMs: gc.durationMs,
                },
            });
        }

        const runIngestionStep = mode === "full" || mode === "index_only";
        const runTracklistStep = mode === "full" || mode === "tracklist_refresh_only" || mode === "tracklist_compute_only";

        const ingestionResult = runIngestionStep
            ? await runMissingRuIngestion({
                ...ingestionInput,
                requestId,
            })
            : null;

        const tracklistBackfill = (parsed.data.dryRun || !runTracklistStep)
            ? emptyTracklistBackfill({
                homeMarket: parsed.data.homeMarket,
                limit: tracklistLimit,
                mode,
            })
            : await runTracklistMissingBackfill({
                homeMarket: parsed.data.homeMarket,
                limit: tracklistLimit,
                mode: mode === "full" || mode === "tracklist_refresh_only" || mode === "tracklist_compute_only"
                    ? mode
                    : "full",
                requestId,
            });

        logger.info("Missing RU ingestion cron summary", {
            requestId,
            mode,
            dryRun: parsed.data.dryRun,
            tracklistLimit,
            ingestionMissingRowsUpserted: ingestionResult?.missingRowsUpserted ?? 0,
            ingestionDurationMs: ingestionResult?.durationMs ?? 0,
            tracklistSnapshotsFetched: tracklistBackfill.tracklistSnapshotsFetched,
            missingTracksComputed: tracklistBackfill.missingTracksComputed,
            mbCacheHit: tracklistBackfill.mbCacheHit,
            mbCacheMiss: tracklistBackfill.mbCacheMiss,
            mbRateLimitedCount: tracklistBackfill.mbRateLimitedCount,
            yandexTracklistFetchFailCount: tracklistBackfill.yandexTracklistFetchFailCount,
            missingTracksNotSupportedCount: tracklistBackfill.missingTracksNotSupportedCount,
        });

        return NextResponse.json({
            success: true,
            requestId,
            mode,
            ...(ingestionResult ?? {}),
            ingestion: ingestionResult,
            tracklistBackfill,
        });
    } catch (error) {
        logger.error("Missing RU ingestion failed", error, { requestId });

        return NextResponse.json(
            {
                success: false,
                requestId,
                message: "INTERNAL_ERROR",
            },
            { status: 500 }
        );
    }
}
