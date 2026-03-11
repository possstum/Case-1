import { NextResponse } from "next/server";
import { z } from "zod";
import { checkAvailabilityForVariant } from "@/lib/services/availabilityService";
import { ApiErrorCode } from "@/lib/observability/errors";
import { logger } from "@/lib/observability/logger";
import { checkRateLimit, getIpIdentifier, rateLimitResponse } from "@/lib/rateLimit";

const bodySchema = z.object({
    provider: z.string().min(1),
    providerId: z.string().min(1),
    market: z.string().length(2).transform((v) => v.toUpperCase()),
});

export async function POST(req: Request) {
    const requestId = crypto.randomUUID();

    try {
        const identifier = `ip_${getIpIdentifier(req)}`;
        const isAllowed = await checkRateLimit(req, identifier);
        if (!isAllowed) return rateLimitResponse();

        const body = await req.json();
        const parsed = bodySchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { success: false, errorCode: ApiErrorCode.VALIDATION_ERROR, details: parsed.error.format(), requestId },
                { status: 400 }
            );
        }

        const checked = await checkAvailabilityForVariant(parsed.data);

        return NextResponse.json({
            success: true,
            status: checked.status,
            checkedAt: checked.checkedAt,
            source: checked.source,
            reason: checked.reason,
            requestId,
        });
    } catch (error) {
        logger.error("Availability check failed", error, { requestId });
        return NextResponse.json(
            { success: false, errorCode: ApiErrorCode.INTERNAL_ERROR, requestId },
            { status: 500 }
        );
    }
}
