import { NextResponse } from "next/server";
import { ApiErrorCode } from "@/lib/observability/errors";
import { logger } from "@/lib/observability/logger";
import { getMissingRuReleases, normalizeMissingRuQuery } from "@/lib/services/missingRuService";

export const dynamic = "force-dynamic";

function parseBooleanFlag(value: string | null): boolean {
    if (!value) return false;
    const normalized = value.trim().toLowerCase();
    return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

export async function GET(req: Request) {
    const requestId = crypto.randomUUID();

    try {
        const { searchParams } = new URL(req.url);
        const debugRequested = parseBooleanFlag(searchParams.get("debug"));
        const liveSearchEnabled = parseBooleanFlag(searchParams.get("liveSearchEnabled"));
        const debugEnabled = process.env.MISSING_RU_DEBUG_ENABLED === "1" || process.env.NODE_ENV !== "production";
        const rawQuery = Object.fromEntries(searchParams.entries());
        logger.info("Missing RU releases API request", {
            requestId,
            path: "/api/releases/missing-ru",
            method: "GET",
            rawQuery,
        });

        const query = normalizeMissingRuQuery(rawQuery);
        const response = await getMissingRuReleases(query, {
            requestId,
            includeDebug: debugRequested && debugEnabled,
            liveSearchEnabled,
        });

        return NextResponse.json({
            success: true,
            requestId,
            ...response,
        });
    } catch (error) {
        logger.error("Missing RU releases API failed", error, { requestId });
        return NextResponse.json(
            {
                success: false,
                errorCode: ApiErrorCode.INTERNAL_ERROR,
                requestId,
            },
            { status: 500 }
        );
    }
}
