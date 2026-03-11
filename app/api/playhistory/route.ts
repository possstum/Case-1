import { NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

const playHistorySchema = z.object({
    releaseItemId: z.string().min(1)
});

export async function GET() {
    try {
        const session = await getServerSession();
        const userId = session?.user?.id;
        if (!userId) return NextResponse.json({ message: "UNAUTHORIZED" }, { status: 401 });

        const history = await prisma.playHistory.findMany({
            where: { userId },
            include: {
                releaseItem: {
                    include: { variants: true }
                }
            },
            orderBy: { playedAt: "desc" },
            take: 50 // limit to last 50
        });

        return NextResponse.json({ success: true, results: history });
    } catch (error) {
        console.error("GET /api/playhistory error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}

export async function POST(req: Request) {
    try {
        const session = await getServerSession();
        const userId = session?.user?.id;
        if (!userId) return NextResponse.json({ message: "UNAUTHORIZED" }, { status: 401 });

        const body = await req.json();
        const parsed = playHistorySchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ message: "INVALID_INPUT", errors: parsed.error.format() }, { status: 400 });
        }

        const { releaseItemId } = parsed.data;

        // Although play history is typically append-only, if we repeatedly hit POST 
        // it will just create new records. There's no unique constraint on PlayHistory
        // so it functions like an append log.

        const record = await prisma.playHistory.create({
            data: {
                userId,
                releaseItemId
            }
        });

        return NextResponse.json({ success: true, record });
    } catch (error) {
        console.error("POST /api/playhistory error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}
