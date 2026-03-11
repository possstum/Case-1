import { getStreamDonor, resolveDonorOrder } from "@/lib/adapters/stream";
import { StreamResolveRequest } from "@/lib/contracts/api";
import { ResolvedStream } from "@/lib/contracts/domain";
import { prisma } from "@/lib/prisma";
import { getReleaseItemById } from "@/lib/repositories/releaseRepository";

async function readCachedStream(releaseItemId: string): Promise<ResolvedStream | null> {
    try {
        const rows = await prisma.$queryRaw<Array<{
            provider: string;
            streamType: ResolvedStream["streamType"];
            streamUrl: string;
            expiresAt: Date;
            metadata: unknown;
        }>>`
            SELECT provider, "streamType", "streamUrl", "expiresAt", metadata
            FROM "StreamResolveCache"
            WHERE "providerId" = ${releaseItemId}
              AND "expiresAt" > NOW()
            ORDER BY "expiresAt" DESC
            LIMIT 1
        `;

        const row = rows[0];
        if (!row) return null;

        return {
            provider: row.provider as ResolvedStream["provider"],
            streamType: row.streamType,
            streamUrl: row.streamUrl,
            expiresAt: row.expiresAt.toISOString(),
        };
    } catch {
        return null;
    }
}

async function cacheResolvedStream(releaseItemId: string, stream: ResolvedStream) {
    const now = new Date();
    const expiresAt = new Date(stream.expiresAt);

    try {
        await prisma.$executeRaw`
            INSERT INTO "StreamResolveCache"
            (id, provider, "providerId", "streamType", "streamUrl", "expiresAt", "resolvedAt", metadata, "createdAt")
            VALUES
            (${crypto.randomUUID()}, ${String(stream.provider)}, ${releaseItemId}, ${stream.streamType}, ${stream.streamUrl}, ${expiresAt}, ${now}, ${JSON.stringify(stream.headers ?? {})}, ${now})
        `;
    } catch {
        // table may not exist before migration
    }
}

function normalizeExpires(expiresAt: string | undefined): string {
    if (!expiresAt) {
        return new Date(Date.now() + 60_000).toISOString();
    }

    const parsed = new Date(expiresAt);
    if (Number.isNaN(parsed.getTime())) {
        return new Date(Date.now() + 60_000).toISOString();
    }

    return parsed.toISOString();
}

export async function resolveStream(input: StreamResolveRequest): Promise<ResolvedStream | null> {
    const cached = await readCachedStream(input.releaseItemId);
    if (cached) return cached;

    const release = await getReleaseItemById(input.releaseItemId);
    if (!release) return null;

    const directVariant = release.variants.find((variant) => variant.previewUrl);
    if (directVariant?.previewUrl) {
        const resolved: ResolvedStream = {
            provider: directVariant.provider ?? directVariant.sourceProvider ?? "youtube",
            streamType: "direct_audio",
            streamUrl: directVariant.previewUrl,
            expiresAt: normalizeExpires(directVariant.streamExpiresAt),
            durationMs: directVariant.durationMs,
        };

        await cacheResolvedStream(input.releaseItemId, resolved);
        return resolved;
    }

    const donorOrder = resolveDonorOrder(input.preferredProviders);

    for (const donorName of donorOrder) {
        const donor = getStreamDonor(donorName);
        const resolved = await donor.resolve({
            releaseItemId: input.releaseItemId,
            title: release.canonicalTitle,
            artist: release.canonicalArtist,
            preferredProviders: input.preferredProviders,
        });

        if (resolved) {
            await cacheResolvedStream(input.releaseItemId, resolved);
            return resolved;
        }
    }

    return null;
}
