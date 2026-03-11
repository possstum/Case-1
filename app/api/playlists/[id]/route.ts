import { NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

const updatePlaylistSchema = z.object({
    name: z.string().min(1).max(255).optional(),
    description: z.string().max(1000).optional()
});

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
    try {
        const session = await getServerSession();
        const userId = session?.user?.id;
        if (!userId) return NextResponse.json({ message: "UNAUTHORIZED" }, { status: 401 });

        const { id } = await params;
        const playlist = await prisma.playlist.findUnique({ where: { id } });

        if (!playlist || playlist.userId !== userId) {
            return NextResponse.json({ message: "NOT_FOUND" }, { status: 404 });
        }

        const body = await req.json();
        const parsed = updatePlaylistSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ message: "INVALID_INPUT", errors: parsed.error.format() }, { status: 400 });
        }

        const updated = await prisma.playlist.update({
            where: { id },
            data: parsed.data
        });

        return NextResponse.json({ success: true, playlist: updated });
    } catch (error) {
        console.error("PATCH /api/playlists/[id] error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
    try {
        const session = await getServerSession();
        const userId = session?.user?.id;
        if (!userId) return NextResponse.json({ message: "UNAUTHORIZED" }, { status: 401 });

        const { id } = await params;
        const playlist = await prisma.playlist.findUnique({ where: { id } });

        if (!playlist || playlist.userId !== userId) {
            return NextResponse.json({ message: "NOT_FOUND" }, { status: 404 });
        }

        await prisma.playlist.delete({ where: { id } });

        return NextResponse.json({ success: true, deleted: true });
    } catch (error) {
        console.error("DELETE /api/playlists/[id] error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}
