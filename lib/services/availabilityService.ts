import { getCatalogAdapter } from "@/lib/adapters/catalog";
import {
    AvailabilityCheckResult,
    AvailabilityMatrixEntry,
    AvailabilityStatus,
    CatalogProvider,
    MarketCode,
    ReleaseItem,
} from "@/lib/contracts/domain";
import { getAvailability, upsertAvailability } from "@/lib/repositories/availabilityRepository";
import { getReleaseItemById } from "@/lib/repositories/releaseRepository";
import { logger } from "@/lib/observability/logger";

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;

function parseProvider(provider: string): CatalogProvider {
    if (provider === "spotify" || provider === "apple_music" || provider === "youtube" || provider === "yandex") {
        return provider;
    }

    if (provider === "apple") return "apple_music";

    throw new Error(`Unsupported provider: ${provider}`);
}

export async function checkAvailabilityForVariant(input: {
    provider: string;
    providerId: string;
    market: MarketCode;
}): Promise<AvailabilityCheckResult> {
    const provider = parseProvider(input.provider);

    const cached = await getAvailability(provider, input.providerId, input.market);
    if (cached && Date.now() - cached.checkedAt.getTime() <= CACHE_TTL_MS) {
        return {
            status: cached.status,
            checkedAt: cached.checkedAt.toISOString(),
            source: "cache",
            reason: cached.reason ?? undefined,
        };
    }

    const adapter = getCatalogAdapter(provider);

    try {
        const checked = await adapter.checkAvailability(input.providerId, input.market);

        await upsertAvailability({
            provider,
            providerId: input.providerId,
            market: input.market,
            status: checked.status,
            source: checked.source,
            reason: checked.reason,
        });

        return checked;
    } catch (error) {
        logger.warn("Availability probe failed", {
            provider,
            providerId: input.providerId,
            market: input.market,
            error: error instanceof Error ? error.message : String(error),
        });

        return {
            status: "UNKNOWN",
            checkedAt: new Date().toISOString(),
            source: "network",
            reason: "AVAILABILITY_CHECK_FAILED",
        };
    }
}

function variantProvider(itemVariant: ReleaseItem["variants"][number]): CatalogProvider | null {
    const provider = itemVariant.provider ?? itemVariant.sourceProvider;
    if (!provider) return null;

    if (provider === "spotify" || provider === "apple_music" || provider === "youtube" || provider === "yandex") {
        return provider;
    }

    return null;
}

function variantProviderId(itemVariant: ReleaseItem["variants"][number]): string | null {
    return itemVariant.providerId ?? itemVariant.sourceId ?? null;
}

export async function buildAvailabilityMatrix(input: {
    releaseItemId: string;
    markets: MarketCode[];
}): Promise<AvailabilityMatrixEntry[]> {
    const release = await getReleaseItemById(input.releaseItemId);
    if (!release) return [];

    const matrix: AvailabilityMatrixEntry[] = [];

    for (const variant of release.variants) {
        const provider = variantProvider(variant);
        const providerId = variantProviderId(variant);
        if (!provider || !providerId) continue;

        for (const market of input.markets) {
            const checked = await checkAvailabilityForVariant({ provider, providerId, market });
            matrix.push({
                provider,
                providerId,
                market,
                status: checked.status,
                checkedAt: checked.checkedAt,
            });
        }
    }

    return matrix;
}

export function summarizeAvailability(input: {
    homeMarket: MarketCode;
    compareMarkets: MarketCode[];
    matrix: AvailabilityMatrixEntry[];
}): {
    homeStatus: AvailabilityStatus;
    availableIn: MarketCode[];
    unavailableIn: MarketCode[];
} {
    const markets = [input.homeMarket, ...input.compareMarkets];
    const perMarket = new Map<MarketCode, AvailabilityStatus>();

    for (const market of markets) {
        const rows = input.matrix.filter((row) => row.market === market);

        let status: AvailabilityStatus = "UNKNOWN";
        if (rows.some((row) => row.status === "AVAILABLE")) {
            status = "AVAILABLE";
        } else if (rows.length > 0 && rows.every((row) => row.status === "UNAVAILABLE")) {
            status = "UNAVAILABLE";
        }

        perMarket.set(market, status);
    }

    const availableIn = Array.from(perMarket.entries())
        .filter(([, status]) => status === "AVAILABLE")
        .map(([market]) => market);

    const unavailableIn = Array.from(perMarket.entries())
        .filter(([, status]) => status === "UNAVAILABLE")
        .map(([market]) => market);

    return {
        homeStatus: perMarket.get(input.homeMarket) ?? "UNKNOWN",
        availableIn,
        unavailableIn,
    };
}
