import { redis } from "@/lib/redis";

export const QUEUE_KEYS = {
    catalogIngest: "catalog_ingest_queue",
    availabilityProbe: "availability_probe_queue",
    missingDiff: "missing_diff_queue",
    streamResolveWarmup: "stream_resolve_warmup_queue",
    deadLetter: "dead_letter_queue",
} as const;

async function enqueue(key: string, payload: unknown) {
    await redis.rpush(key, JSON.stringify(payload));
}

export async function enqueueCatalogIngest(payload: {
    source: "charts" | "new" | "for_you";
    market: string;
    cursor?: string;
}) {
    await enqueue(QUEUE_KEYS.catalogIngest, payload);
}

export async function enqueueAvailabilityProbe(payload: {
    provider: string;
    providerId: string;
    markets: string[];
}) {
    await enqueue(QUEUE_KEYS.availabilityProbe, payload);
}

export async function enqueueMissingDiff(payload: {
    releaseItemId: string;
    homeMarket: string;
    compareMarkets: string[];
}) {
    await enqueue(QUEUE_KEYS.missingDiff, payload);
}

export async function enqueueStreamResolveWarmup(payload: {
    releaseItemId: string;
    preferredProviders: Array<"youtube" | "vk" | "telegram" | "soundcloud">;
}) {
    await enqueue(QUEUE_KEYS.streamResolveWarmup, payload);
}

export async function popQueuePayload<T>(key: string): Promise<T | null> {
    const raw = await redis.lpop(key);
    if (!raw) return null;

    try {
        return JSON.parse(raw) as T;
    } catch {
        return null;
    }
}

export async function moveToDlq(payload: unknown, reason: string) {
    await enqueue(QUEUE_KEYS.deadLetter, {
        reason,
        failedAt: new Date().toISOString(),
        payload,
    });
}
