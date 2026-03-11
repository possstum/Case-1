import { NextResponse } from "next/server";
import { getChartsReleases } from "@/lib/services/discoveryService";

export const dynamic = "force-dynamic";

export async function GET() {
    const requestId = crypto.randomUUID();

    try {
        const results = await getChartsReleases(30);
        return NextResponse.json({ success: true, requestId, results });
    } catch {
        return NextResponse.json({ success: false, requestId, message: "NOT_AVAILABLE", results: [] }, { status: 500 });
    }
}
