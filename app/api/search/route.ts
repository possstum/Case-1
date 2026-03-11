import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/auth";
import { checkRateLimit, getIpIdentifier, rateLimitResponse } from "@/lib/rateLimit";
import { ApiErrorCode } from "@/lib/observability/errors";
import { logger } from "@/lib/observability/logger";
import { performSearch } from "@/lib/services/searchService";
import { performMissingOnlySearch } from "@/lib/services/searchMissingOnlyService";
import { getEnabledCatalogSourcesQueryValue } from "@/lib/config/runtimeEnv";
import { z } from "zod";

export const dynamic = "force-dynamic";

const DEFAULT_ENABLED_SOURCES = getEnabledCatalogSourcesQueryValue();

const searchSchema = z.object({
    q: z.string().default("").transform((value) => value.trim()),
    entityType: z.enum(["track", "album", "all"]).default("all"),
    types: z.string().default(""),
    sources: z.string().default(DEFAULT_ENABLED_SOURCES),
    homeMarket: z.string().length(2).default("RU").transform((v) => v.toUpperCase()),
    compareMarkets: z
        .string()
        .default("US,GB,DE")
        .transform((v) => v.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean)),
    missingOnly: z.preprocess((value) => {
        if (typeof value === "boolean") return value;
        if (typeof value === "string") {
            const normalized = value.trim().toLowerCase();
            if (["1", "true", "yes", "on"].includes(normalized)) return true;
            if (["0", "false", "no", "off", ""].includes(normalized)) return false;
        }

        return value;
    }, z.boolean()).default(false),
    includePolicy: z.preprocess((value) => {
        if (typeof value === "boolean") return value;
        if (typeof value === "string") {
            const normalized = value.trim().toLowerCase();
            if (["1", "true", "yes", "on"].includes(normalized)) return true;
            if (["0", "false", "no", "off", ""].includes(normalized)) return false;
        }

        return value;
    }, z.boolean()).default(true),
    includePolicyMedium: z.preprocess((value) => {
        if (typeof value === "boolean") return value;
        if (typeof value === "string") {
            const normalized = value.trim().toLowerCase();
            if (["1", "true", "yes", "on"].includes(normalized)) return true;
            if (["0", "false", "no", "off", ""].includes(normalized)) return false;
        }

        return value;
    }, z.boolean()).default(false),
    limit: z.coerce.number().min(1).max(500).default(50),
    offset: z.coerce.number().min(0).max(5000).default(0),
    maxPerSource: z.coerce.number().min(10).max(300).optional(),
}).superRefine((value, context) => {
    if (!value.missingOnly && value.q.length === 0) {
        context.addIssue({
            code: "custom",
            path: ["q"],
            message: "Query string is required when missingOnly is false",
        });
    }
});

export async function GET(req: Request) {
    const requestId = crypto.randomUUID();

    try {
        const session = await getServerSession();

        const userId = session?.user?.id;
        const identifier = userId ? `user_${userId}` : `ip_${getIpIdentifier(req)}`;

        const isAllowed = await checkRateLimit(req, identifier);
        if (!isAllowed) {
            return rateLimitResponse();
        }

        const { searchParams } = new URL(req.url);
        const parsedParams = searchSchema.safeParse(Object.fromEntries(searchParams));

        if (!parsedParams.success) {
            logger.warn("Search API validation failed", { requestId, errors: parsedParams.error.format() });
            return NextResponse.json(
                {
                    success: false,
                    errorCode: ApiErrorCode.VALIDATION_ERROR,
                    details: parsedParams.error.format(),
                    requestId,
                },
                { status: 400 }
            );
        }

        const searchInput = {
            requestId,
            ...parsedParams.data,
        };

        const response = searchInput.missingOnly
            ? await performMissingOnlySearch(searchInput)
            : await performSearch(searchInput);

        return NextResponse.json(response);
    } catch (error) {
        logger.error("Search API Error", error, { requestId });
        return NextResponse.json(
            {
                success: false,
                errorCode: ApiErrorCode.INTERNAL_ERROR,
                requestId,
            },
            { status: 500 }
        );
    }
}
