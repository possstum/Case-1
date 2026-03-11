import { NextResponse } from "next/server";
import { z } from "zod";
import { buildAvailabilityMatrix } from "@/lib/services/availabilityService";
import { ApiErrorCode } from "@/lib/observability/errors";
import { logger } from "@/lib/observability/logger";

const querySchema = z.object({
    releaseItemId: z.string().min(1),
    markets: z
        .string()
        .min(1)
        .transform((v) => v.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean)),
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

        const matrix = await buildAvailabilityMatrix(parsed.data);

        return NextResponse.json({
            success: true,
            releaseItemId: parsed.data.releaseItemId,
            matrix,
            requestId,
        });
    } catch (error) {
        logger.error("Availability matrix failed", error, { requestId });
        return NextResponse.json(
            { success: false, errorCode: ApiErrorCode.INTERNAL_ERROR, requestId },
            { status: 500 }
        );
    }
}
