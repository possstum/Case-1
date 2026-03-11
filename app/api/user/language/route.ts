import { NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

const languageSchema = z.object({
    locale: z.enum(["en", "ru"]),
});

export async function POST(req: Request) {
    try {
        const session = await getServerSession();
        if (!session?.user?.email) {
            return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
        }

        const body = await req.json();
        const result = languageSchema.safeParse(body);

        if (!result.success) {
            return NextResponse.json({ message: "INVALID_INPUT" }, { status: 400 });
        }

        await prisma.user.update({
            where: { email: session.user.email },
            data: { preferredLanguage: result.data.locale }
        });

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error("Error updating language:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}
