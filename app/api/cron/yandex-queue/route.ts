import { NextResponse } from "next/server";
import { authorizeCronRequest } from "@/lib/api/cronAuth";
import { processAvailabilityQueue } from "@/lib/integrations/yandex-worker";

// A secure route that can be called by Vercel Cron or a similar scheduler
// e.g. GET /api/cron/yandex-queue
// Should ideally check an authorization header in production (like process.env.CRON_SECRET)

export const maxDuration = 60; // Max allowed execution time

export async function GET(req: Request) {
    const authError = authorizeCronRequest(req);
    if (authError) {
        return authError;
    }

    try {
        const processedCount = await processAvailabilityQueue();
        return NextResponse.json({
            success: true,
            message: `Processed ${processedCount} items from Yandex availability queue.`
        });
    } catch (error) {
        console.error("Yandex Cron Error:", error);
        return NextResponse.json({ success: false, message: "Internal Server Error" }, { status: 500 });
    }
}
