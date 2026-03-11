import { NextResponse } from "next/server";
import { getHotReleases } from "@/lib/services/discoveryService";

export const dynamic = "force-dynamic";

export async function GET() {
    const requestId = crypto.randomUUID();

    try {
        const results = await getHotReleases(20);
        return NextResponse.json({ success: true, requestId, results });
    } catch {
        return NextResponse.json({ success: false, requestId, error: "INTERNAL_ERROR" }, { status: 500 });
    }
}
