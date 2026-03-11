import { NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

const likeSchema = z.object({
    releaseItemId: z.string().min(1)
});

export async function GET() {
    try {
        const session = await getServerSession();
        const userId = session?.user?.id;
        if (!userId) return NextResponse.json({ message: "UNAUTHORIZED" }, { status: 401 });

        const likes = await prisma.like.findMany({
            where: { userId },
            include: {
                releaseItem: {
                    include: { variants: true }
                }
            },
            orderBy: { createdAt: "desc" }
        });

        return NextResponse.json({ success: true, results: likes });
    } catch (error) {
        console.error("GET /api/likes error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}

export async function POST(req: Request) {
    try {
        const session = await getServerSession();
        const userId = session?.user?.id;
        if (!userId) return NextResponse.json({ message: "UNAUTHORIZED" }, { status: 401 });

        const body = await req.json();
        const parsed = likeSchema.safeParse(body);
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

        // Idempotent like creation
        const like = await prisma.like.upsert({
            where: {
                userId_releaseItemId: {
                    userId,
                    releaseItemId
                }
            },
            update: {}, // do nothing if exists
            create: {
                userId,
                releaseItemId
            }
        });

        return NextResponse.json({ success: true, like });
    } catch (error) {
        console.error("POST /api/likes error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}

export async function DELETE(req: Request) {
    try {
        const session = await getServerSession();
        const userId = session?.user?.id;
        if (!userId) return NextResponse.json({ message: "UNAUTHORIZED" }, { status: 401 });

        const body = await req.json();
        const parsed = likeSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ message: "INVALID_INPUT", errors: parsed.error.format() }, { status: 400 });
        }

        const { releaseItemId } = parsed.data;

        try {
            await prisma.like.delete({
                where: {
                    userId_releaseItemId: {
                        userId,
                        releaseItemId
                    }
                }
            });
        } catch (e: unknown) {
            // Ignore if it doesn't exist
            const isKnown = typeof e === "object" && e !== null && "code" in e && (e as { code?: string }).code === "P2025";
            if (!isKnown) {
                throw e;
            }
        }

        return NextResponse.json({ success: true, deleted: true });
    } catch (error) {
        console.error("DELETE /api/likes error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}
