import { NextResponse } from "next/server";
import { z } from "zod";
import { checkPresenceSafe, validateRuleSignature, currentSafeMode } from "@/lib/integrations/yandexSafe";
import { checkRateLimit, rateLimitResponse, getIpIdentifier } from "@/lib/rateLimit";

const checkSchema = z.object({
    trackIds: z.array(z.string()).min(1).max(50)
});

export async function POST(req: Request) {
    try {
        // Enforce Rate Limiting
        const identifier = `ip_${getIpIdentifier(req)}`;
        const isAllowed = await checkRateLimit(req, identifier);

        if (!isAllowed) {
            return rateLimitResponse();
        }

        // 1. Verify Authentication / Allowlist for manual triggers
        const token = req.headers.get("x-yandex-rule-signature");
        const isAuthorized = validateRuleSignature(token);

        // Optional: Block unauthorized requests depending on your security architecture
        // If mode is MANUAL, we absolutely require an authorized token.
        if (currentSafeMode === "MANUAL" && !isAuthorized) {
            return NextResponse.json({ message: "UNAUTHORIZED_FOR_MANUAL_MODE" }, { status: 403 });
        }

        // Strict rejection for modes that completely disable active network checks
        if (currentSafeMode === "OFF" || currentSafeMode === "PASSIVE_FILTER") {
            return NextResponse.json({ message: "CHECKS_DISABLED_BY_SAFE_MODE" }, { status: 403 });
        }

        // 2. Parse Body
        const body = await req.json();
        const parsedParams = checkSchema.safeParse(body);

        if (!parsedParams.success) {
            return NextResponse.json({ message: "INVALID_INPUT", errors: parsedParams.error.format() }, { status: 400 });
        }

        const { trackIds } = parsedParams.data;

        // 3. Process Checks via Safe Layer
        const results = [];
        for (const trackId of trackIds) {
            // If authorized, we can forcefully request a network check, bypassing caches
            // Only if mode supports it (e.g. MANUAL, EXPERIMENTAL)
            const forceNetwork = isAuthorized;
            const result = await checkPresenceSafe(trackId, forceNetwork);
            results.push({ trackId, ...result });
        }

        return NextResponse.json({
            success: true,
            mode: currentSafeMode,
            results
        });

    } catch (error) {
        console.error("Yandex Check API Error:", error);
        return NextResponse.json({ message: "INTERNAL_ERROR" }, { status: 500 });
    }
}
