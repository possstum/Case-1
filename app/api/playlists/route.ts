import { NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

const createPlaylistSchema = z.object({
    name: z.string().min(1).max(255),
    description: z.string().max(1000).optional()
});

export async function GET() {
    try {
        const session = await getServerSession();
        const userId = session?.user?.id;
        if (!userId) return NextResponse.json({ message: "UNAUTHORIZED" }, { status: 401 });

        const playlists = await prisma.playlist.findMany({
            where: { userId },
            orderBy: { createdAt: "desc" }
        });

        return NextResponse.json({ success: true, results: playlists });
    } catch (error) {
        console.error("GET /api/playlists error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}

export async function POST(req: Request) {
    try {
        const session = await getServerSession();
        const userId = session?.user?.id;
        if (!userId) return NextResponse.json({ message: "UNAUTHORIZED" }, { status: 401 });

        const body = await req.json();
        const parsed = createPlaylistSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ message: "INVALID_INPUT", errors: parsed.error.format() }, { status: 400 });
        }

        const { name, description } = parsed.data;

        const playlist = await prisma.playlist.create({
            data: {
                userId,
                name,
                description
            }
        });

        return NextResponse.json({ success: true, playlist });
    } catch (error) {
        console.error("POST /api/playlists error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}
