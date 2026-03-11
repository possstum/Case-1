import { NextResponse } from "next/server";

import { logger } from "@/lib/observability/logger";
import {
    getReleaseTracklistSnapshot,
    TracklistSnapshotProvider,
} from "@/lib/services/tracklistMissingService";

export const dynamic = "force-dynamic";

function parseSource(value: string | null): TracklistSnapshotProvider | null {
    if (value === "yandex_ru" || value === "musicbrainz") return value;
    return null;
}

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
        const source = parseSource(searchParams.get("source"));
        if (!source) {
            return NextResponse.json(
                {
                    success: false,
                    requestId,
                    message: "SOURCE_REQUIRED",
                },
                { status: 400 }
            );
        }

        const homeMarket = normalizeMarket(searchParams.get("homeMarket"));
        const snapshot = await getReleaseTracklistSnapshot({
            releaseItemId: id,
            source,
            homeMarket,
        });

        if (!snapshot) {
            return NextResponse.json(
                {
                    success: false,
                    requestId,
                    message: "TRACKLIST_SNAPSHOT_NOT_FOUND",
                    releaseId: id,
                    source,
                },
                { status: 404 }
            );
        }

        return NextResponse.json(snapshot);
    } catch (error) {
        logger.error("Release tracklist API failed", error, { requestId });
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
