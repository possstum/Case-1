import { AvailabilityStatus, CatalogProvider } from "@/lib/contracts/domain";
import { prisma } from "@/lib/prisma";

interface AvailabilityRow {
    provider: string;
    providerId: string;
    market: string;
    status: AvailabilityStatus;
    checkedAt: Date;
    source: "cache" | "network" | "worker";
    reason: string | null;
}

function normalizeAvailabilityStatus(value: string): AvailabilityStatus {
    if (value === "AVAILABLE" || value === "UNAVAILABLE" || value === "UNKNOWN") {
        return value;
    }

    return "UNKNOWN";
}

export async function getAvailability(
    provider: CatalogProvider,
    providerId: string,
    market: string
): Promise<AvailabilityRow | null> {
    try {
        const rows = await prisma.$queryRaw<AvailabilityRow[]>`
            SELECT provider, "providerId", market, status, "checkedAt", source, reason
            FROM "AvailabilityCache"
            WHERE provider = ${provider}
              AND "providerId" = ${providerId}
              AND market = ${market}
            LIMIT 1
        `;

        const row = rows[0];
        if (!row) return null;

        return {
            ...row,
            status: normalizeAvailabilityStatus(row.status),
        };
    } catch {
        return null;
    }
}

export async function upsertAvailability(params: {
    provider: CatalogProvider;
    providerId: string;
    market: string;
    status: AvailabilityStatus;
    source: "cache" | "network" | "worker";
    reason?: string;
}) {
    const now = new Date();
    const id = crypto.randomUUID();

    try {
        await prisma.$executeRaw`
            INSERT INTO "AvailabilityCache"
            (id, provider, "providerId", market, status, "checkedAt", source, reason, "createdAt", "updatedAt")
            VALUES
            (${id}, ${params.provider}, ${params.providerId}, ${params.market}, ${params.status}, ${now}, ${params.source}, ${params.reason ?? null}, ${now}, ${now})
            ON CONFLICT (provider, "providerId", market)
            DO UPDATE SET
                status = EXCLUDED.status,
                "checkedAt" = EXCLUDED."checkedAt",
                source = EXCLUDED.source,
                reason = EXCLUDED.reason,
                "updatedAt" = EXCLUDED."updatedAt"
        `;
    } catch {
        // Table may not exist before migration is applied.
    }
}

export async function getAvailabilityMatrix(params: {
    releaseItemId: string;
    markets: string[];
}) {
    if (params.markets.length === 0) return [];

    try {
        const rows = await prisma.$queryRaw<Array<{
            provider: string;
            providerId: string;
            market: string;
            status: string;
            checkedAt: Date;
        }>>`
            SELECT
                COALESCE(ac.provider, rv."sourceProvider") AS provider,
                COALESCE(ac."providerId", rv."sourceId") AS "providerId",
                ac.market,
                COALESCE(ac.status, 'UNKNOWN') AS status,
                COALESCE(ac."checkedAt", NOW()) AS "checkedAt"
            FROM "ReleaseSourceVariant" rv
            LEFT JOIN "AvailabilityCache" ac
                ON (ac.provider = rv."sourceProvider"
                    AND ac."providerId" = rv."sourceId"
                    AND ac.market = ANY(${params.markets}))
            WHERE rv."releaseItemId" = ${params.releaseItemId}
        `;

        return rows.map((row) => ({
            ...row,
            status: normalizeAvailabilityStatus(row.status),
        }));
    } catch {
        return [];
    }
}
