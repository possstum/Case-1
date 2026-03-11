import { NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

const trackSchema = z.object({
    releaseItemId: z.string().min(1)
});

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
    try {
        const session = await getServerSession();
        const userId = session?.user?.id;
        if (!userId) return NextResponse.json({ message: "UNAUTHORIZED" }, { status: 401 });

        const { id: playlistId } = await params;

        const playlist = await prisma.playlist.findUnique({
            where: { id: playlistId },
            include: {
                tracks: {
                    orderBy: { order: "asc" },
                    include: {
                        releaseItem: {
                            include: { variants: true }
                        }
                    }
                }
            }
        });

        if (!playlist || playlist.userId !== userId) {
            return NextResponse.json({ message: "NOT_FOUND" }, { status: 404 });
        }

        return NextResponse.json({ success: true, results: playlist.tracks });
    } catch (error) {
        console.error("GET /api/playlists/[id]/tracks error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
    try {
        const session = await getServerSession();
        const userId = session?.user?.id;
        if (!userId) return NextResponse.json({ message: "UNAUTHORIZED" }, { status: 401 });

        const { id: playlistId } = await params;
        const playlist = await prisma.playlist.findUnique({ where: { id: playlistId } });

        if (!playlist || playlist.userId !== userId) {
            return NextResponse.json({ message: "NOT_FOUND" }, { status: 404 });
        }

        const body = await req.json();
        const parsed = trackSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ message: "INVALID_INPUT", errors: parsed.error.format() }, { status: 400 });
        }

        const { releaseItemId } = parsed.data;

        // Ensure the release item actually exists in our DB before trying to link
        const itemExists = await prisma.releaseItem.findUnique({
            where: { id: releaseItemId }
        });

        if (!itemExists) {
            return NextResponse.json({ message: "RELEASE_ITEM_NOT_FOUND" }, { status: 404 });
        }

        const lastTrack = await prisma.playlistTrack.findFirst({
            where: { playlistId },
            orderBy: { order: "desc" }
        });

        const nextOrder = lastTrack ? lastTrack.order + 1 : 0;

        const track = await prisma.playlistTrack.upsert({
            where: {
                playlistId_releaseItemId: {
                    playlistId,
                    releaseItemId
                }
            },
            update: {}, // idempotent update
            create: {
                playlistId,
                releaseItemId,
                order: nextOrder
            }
        });

        return NextResponse.json({ success: true, track });
    } catch (error) {
        console.error("POST /api/playlists/[id]/tracks error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
    try {
        const session = await getServerSession();
        const userId = session?.user?.id;
        if (!userId) return NextResponse.json({ message: "UNAUTHORIZED" }, { status: 401 });

        const { id: playlistId } = await params;
        const playlist = await prisma.playlist.findUnique({ where: { id: playlistId } });

        if (!playlist || playlist.userId !== userId) {
            return NextResponse.json({ message: "NOT_FOUND" }, { status: 404 });
        }

        const body = await req.json();
        const parsed = trackSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ message: "INVALID_INPUT", errors: parsed.error.format() }, { status: 400 });
        }

        const { releaseItemId } = parsed.data;

        try {
            await prisma.playlistTrack.delete({
                where: {
                    playlistId_releaseItemId: {
                        playlistId,
                        releaseItemId
                    }
                }
            });
        } catch (e: unknown) {
            const isKnown = typeof e === "object" && e !== null && "code" in e && (e as { code?: string }).code === "P2025";
            if (!isKnown) {
                throw e;
            }
        }

        return NextResponse.json({ success: true, deleted: true });
    } catch (error) {
        console.error("DELETE /api/playlists/[id]/tracks error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}
