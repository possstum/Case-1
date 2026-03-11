import { NextResponse } from "next/server";

import { logger } from "@/lib/observability/logger";
import { getMissingTracksForRelease } from "@/lib/services/tracklistMissingService";

export const dynamic = "force-dynamic";

function normalizeMarket(value: string | null): string {
    const normalized = value?.trim().toUpperCase();
    if (!normalized || normalized.length !== 2) return "RU";
    return normalized;
}

export async function GET(
    req: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const requestId = crypto.randomUUID();

    try {
        const { id } = await params;
        if (!id) {
            return NextResponse.json(
                {
                    success: false,
                    requestId,
                    message: "RELEASE_ID_REQUIRED",
                },
                { status: 400 }
            );
        }

        const searchParams = new URL(req.url).searchParams;
        const homeMarket = normalizeMarket(searchParams.get("homeMarket"));

        const response = await getMissingTracksForRelease({
            releaseItemId: id,
            homeMarket,
        });

        return NextResponse.json(response);
    } catch (error) {
        logger.error("Release missing-tracks API failed", error, { requestId });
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
