import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveStream } from "@/lib/services/streamResolverService";
import { ApiErrorCode } from "@/lib/observability/errors";
import { logger } from "@/lib/observability/logger";
import { checkRateLimit, getIpIdentifier, rateLimitResponse } from "@/lib/rateLimit";

const bodySchema = z.object({
    releaseItemId: z.string().min(1),
    preferredProviders: z.array(z.enum(["youtube", "vk", "telegram", "soundcloud"]))
        .optional(),
    clientCapabilities: z.object({
        supportsHls: z.boolean().optional(),
        supportsWebm: z.boolean().optional(),
    }).optional(),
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

        const resolved = await resolveStream(parsed.data);
        if (!resolved) {
            return NextResponse.json(
                { success: false, errorCode: ApiErrorCode.STREAM_NOT_FOUND, requestId },
                { status: 404 }
            );
        }

        return NextResponse.json({
            success: true,
            requestId,
            streamUrl: resolved.streamUrl,
            streamType: resolved.streamType,
            expiresAt: resolved.expiresAt,
            durationMs: resolved.durationMs,
            provider: resolved.provider,
            headers: resolved.headers,
        });
    } catch (error) {
        logger.error("Stream resolve failed", error, { requestId });
        return NextResponse.json(
            { success: false, errorCode: ApiErrorCode.RESOLVE_FAILED, requestId },
            { status: 500 }
        );
    }
}
