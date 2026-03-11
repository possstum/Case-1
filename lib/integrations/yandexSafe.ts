import { AvailabilityStatus } from "@/lib/contracts/domain";
import { prisma } from "../prisma";

export enum YandexSafeMode {
    OFF = "OFF",                       // Complete shutdown, no availability assertion
    MANUAL = "MANUAL",                 // Only manual trigger (admin route) allows network requests
    PASSIVE_FILTER = "PASSIVE_FILTER", // Filters search results but doesn't actively fetch new data
    APPROVED = "APPROVED",             // Official adapter (stub for now)
    EXPERIMENTAL = "EXPERIMENTAL"      // The aggressive background queue we had earlier
}

export type YandexPresenceSource = "CACHE" | "NETWORK" | "STUB" | "SAFE_MODE";

export interface YandexPresenceResult {
    status: AvailabilityStatus;
    source: YandexPresenceSource;
    reason: string;
    cachedAt?: Date;
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const SAFE_MODE_VALUES = new Set(Object.values(YandexSafeMode));

function parseSafeMode(value: string | undefined): YandexSafeMode {
    const normalized = value?.trim().toUpperCase();
    if (normalized && SAFE_MODE_VALUES.has(normalized as YandexSafeMode)) {
        return normalized as YandexSafeMode;
    }

    return YandexSafeMode.OFF;
}

function fromBooleanAvailability(value: boolean): AvailabilityStatus {
    return value ? "AVAILABLE" : "UNAVAILABLE";
}

// Read mode from env, default to OFF if not set for safety.
export const currentSafeMode = parseSafeMode(process.env.YANDEX_SAFE_MODE);

/**
 * Validates a secure token against our `.env` configuration for manual triggers.
 */
export function validateRuleSignature(token: string | null): boolean {
    const validSignature = process.env.YANDEX_RULE_SIGNATURE;
    if (!validSignature) return false;
    return token === validSignature;
}

/**
 * Safely checks presence. Behavior completely changes based on YandexSafeMode.
 */
export async function checkPresenceSafe(trackId: string, forceNetwork = false): Promise<YandexPresenceResult> {
    // 1. Read cache first (still useful for metadata diagnostics when checks are disabled).
    const cached = await prisma.yandexPresenceCache.findUnique({
        where: { trackId }
    });

    const isCacheValid = cached && (Date.now() - cached.lastChecked.getTime() < CACHE_TTL_MS);

    // 2. Cache invalid or missing. Check Safe Mode rules for network access.

    if (currentSafeMode === YandexSafeMode.OFF || currentSafeMode === YandexSafeMode.PASSIVE_FILTER) {
        // STRICT BLOCK: no network requests and no availability assertion.
        return {
            status: "UNKNOWN",
            source: "SAFE_MODE",
            reason: "CHECK_DISABLED",
            cachedAt: cached?.lastChecked,
        };
    }

    if (currentSafeMode === YandexSafeMode.MANUAL && !forceNetwork) {
        // MANUAL mode requires `forceNetwork=true` (which comes from an authenticated route).
        // Otherwise, behaves like disabled check.
        return {
            status: "UNKNOWN",
            source: "SAFE_MODE",
            reason: "CHECK_DISABLED",
            cachedAt: cached?.lastChecked,
        };
    }

    // 3. If cache is valid in active modes, return it immediately (fastest path).
    if (isCacheValid) {
        return {
            status: fromBooleanAvailability(cached.isAvailable),
            source: "CACHE",
            reason: cached.isAvailable ? "YANDEX_CACHE_AVAILABLE" : "YANDEX_CACHE_UNAVAILABLE",
            cachedAt: cached.lastChecked,
        };
    }

    // 4. We are allowed to execute a network request (EXPERIMENTAL, APPROVED, or MANUAL+force)

    if (currentSafeMode === YandexSafeMode.APPROVED) {
        // Here we'd call an official, approved API.
        // For now, it's a stub representing an approved adapter.
        const stubResult = true; // Assume available in stub

        await prisma.yandexPresenceCache.upsert({
            where: { trackId },
            update: { isAvailable: stubResult, lastChecked: new Date() },
            create: { trackId, isAvailable: stubResult }
        });

        return {
            status: fromBooleanAvailability(stubResult),
            source: "STUB",
            reason: "YANDEX_APPROVED_STUB_AVAILABLE",
        };
    }

    if (currentSafeMode === YandexSafeMode.EXPERIMENTAL || (currentSafeMode === YandexSafeMode.MANUAL && forceNetwork)) {
        // Use our reverse-engineered logic
        try {
            // Lazy load the actual experimental integration so it's not imported if OFF
            const { isTrackAvailable } = await import("./yandex");
            const isAvailable = await isTrackAvailable(trackId);

            await prisma.yandexPresenceCache.upsert({
                where: { trackId },
                update: { isAvailable, lastChecked: new Date() },
                create: { trackId, isAvailable }
            });

            return {
                status: fromBooleanAvailability(isAvailable),
                source: "NETWORK",
                reason: isAvailable ? "YANDEX_NETWORK_AVAILABLE" : "YANDEX_NETWORK_UNAVAILABLE",
            };
        } catch (error) {
            console.error(`[YandexSafe] EXPERIMENTAL check failed for ${trackId}:`, error);
            return {
                status: "UNKNOWN",
                source: "SAFE_MODE",
                reason: "CHECK_FAILED",
                cachedAt: cached?.lastChecked,
            };
        }
    }

    // Fallback
    return {
        status: "UNKNOWN",
        source: "SAFE_MODE",
        reason: "CHECK_DISABLED",
        cachedAt: cached?.lastChecked,
    };
}
