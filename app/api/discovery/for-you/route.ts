import { NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth";
import { getForYouReleases } from "@/lib/services/discoveryService";

export const dynamic = "force-dynamic";

export async function GET() {
    const requestId = crypto.randomUUID();

    try {
        const session = await getServerSession();
        const userId = session?.user?.id;
        if (!userId) {
            return NextResponse.json({ message: "UNAUTHORIZED" }, { status: 401 });
        }

        const data = await getForYouReleases(userId, 20);
        return NextResponse.json({
            success: true,
            requestId,
            results: data.results,
            message: data.coldStart ? "COLD_START" : undefined,
        });
    } catch {
        return NextResponse.json({ success: false, error: "INTERNAL_ERROR" }, { status: 500 });
    }
}
