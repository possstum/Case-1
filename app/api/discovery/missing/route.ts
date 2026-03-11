import { NextResponse } from "next/server";
import { z } from "zod";
import { getMissingInMarketFeed } from "@/lib/services/discoveryService";
import { ApiErrorCode } from "@/lib/observability/errors";
import { logger } from "@/lib/observability/logger";

const querySchema = z.object({
    homeMarket: z.string().length(2).default("RU").transform((v) => v.toUpperCase()),
    from: z.enum(["charts", "new", "for_you"]).optional(),
    limit: z.coerce.number().min(1).max(50).default(20),
    cursor: z.string().optional(),
});

export async function GET(req: Request) {
    const requestId = crypto.randomUUID();

    try {
        const { searchParams } = new URL(req.url);
        const parsed = querySchema.safeParse(Object.fromEntries(searchParams));
        if (!parsed.success) {
            return NextResponse.json(
                { success: false, errorCode: ApiErrorCode.VALIDATION_ERROR, details: parsed.error.format(), requestId },
                { status: 400 }
            );
        }

        const result = await getMissingInMarketFeed(parsed.data);

        return NextResponse.json({
            success: true,
            requestId,
            cursor: result.cursor,
            results: result.results,
        });
    } catch (error) {
        logger.error("Missing discovery failed", error, { requestId });
        return NextResponse.json(
            { success: false, errorCode: ApiErrorCode.INTERNAL_ERROR, requestId },
            { status: 500 }
        );
    }
}
