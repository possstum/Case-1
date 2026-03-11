import { NextResponse } from "next/server";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";

export async function POST(req: Request) {
    try {
        const body = await req.json();
        const { hash, ...data } = body;

        if (!hash) {
            return NextResponse.json({ message: "INVALID_INPUT" }, { status: 401 });
        }

        const botToken = process.env.TELEGRAM_BOT_TOKEN;
        if (!botToken) {
            console.error("TELEGRAM_BOT_TOKEN is missing in env");
            return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
        }

        const authDate = parseInt(data.auth_date, 10);
        const now = Math.floor(Date.now() / 1000);
        if (!authDate || now - authDate > 300) {
            return NextResponse.json({ message: "TELEGRAM_AUTH_EXPIRED" }, { status: 401 });
        }

        const dataCheckArr = [];
        for (const key in data) {
            if (data[key] !== undefined && data[key] !== null) {
                dataCheckArr.push(`${key}=${data[key]}`);
            }
        }
        dataCheckArr.sort();
        const dataCheckString = dataCheckArr.join("\n");

        const secretKey = crypto.createHash("sha256").update(botToken).digest();
        const generatedHash = crypto
            .createHmac("sha256", secretKey)
            .update(dataCheckString)
            .digest("hex");

        if (generatedHash !== hash) {
            return NextResponse.json({ message: "INVALID_TELEGRAM_HASH" }, { status: 401 });
        }

        const telegramId = data.id.toString();
        const telegramUsername = data.username || data.first_name || `tg_${telegramId}`;
        const pseudoEmail = `${telegramId}@telegram.local`;

        let user = await prisma.user.findUnique({
            where: { email: pseudoEmail },
        });

        if (!user) {
            user = await prisma.user.create({
                data: {
                    email: pseudoEmail,
                    name: telegramUsername,
                    image: data.photo_url || null,
                },
            });
        }

        return NextResponse.json({
            success: true,
            user: {
                id: user.id,
                email: user.email,
                name: user.name,
            }
        });

    } catch (error) {
        console.error("Telegram API Route Error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}
