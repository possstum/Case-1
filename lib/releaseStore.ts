import { prisma } from "./prisma";
import { UnifiedReleaseItem, ReleaseMergeLogDTO } from "./pipeline/dedupe";


export async function upsertReleaseItem(item: UnifiedReleaseItem) {
    // We need to identify if this cluster already exists in our DB.
    // The most reliable way is to check if ANY of the variants in this cluster 
    // already exist in the database.

    let existingVariant;

    try {
        existingVariant = await prisma.releaseSourceVariant.findFirst({
            where: {
                OR: item.variants.map((v) => ({
                    sourceProvider: v.sourceProvider,
                    sourceId: v.sourceId,
                })),
            },
            select: { releaseItemId: true },
        });
    } catch (e) {
        // Graceful degradation when PostgreSQL is not responsive
        // Do not persist, just return the temporary item ID.
        return item.id;
    }

    return await prisma.$transaction(async (tx) => {
        let releaseItemId = existingVariant?.releaseItemId;

        if (!releaseItemId) {
            // Create new ReleaseItem
            const newRelease = await tx.releaseItem.create({
                data: {
                    title: item.canonicalTitle,
                    artist: item.canonicalArtist,
                    canonicalTitle: item.canonicalTitle,
                    canonicalArtist: item.canonicalArtist,
                    coverUrl: item.coverUrl,
                }
            });
            releaseItemId = newRelease.id;
        } else {
            // Optional: Update existing ReleaseItem (e.g. if we found a better coverUrl)
            if (item.coverUrl) {
                await tx.releaseItem.update({
                    where: { id: releaseItemId },
                    data: {
                        coverUrl: item.coverUrl,
                        canonicalTitle: item.canonicalTitle,
                        canonicalArtist: item.canonicalArtist
                    }
                });
            }
        }

        // 2. Upsert all variants attached to this cluster
        for (const variant of item.variants) {
            await tx.releaseSourceVariant.upsert({
                where: {
                    sourceProvider_sourceId: {
                        sourceProvider: variant.sourceProvider,
                        sourceId: variant.sourceId
                    }
                },
                update: {
                    // Make sure it points to our merged ReleaseItem
                    releaseItemId: releaseItemId,
                    url: variant.url,
                    provider: variant.provider ?? variant.sourceProvider,
                    providerId: variant.providerId ?? variant.sourceId,
                    externalUrl: variant.externalUrl ?? variant.url,
                    durationMs: variant.durationMs,
                    isrc: variant.isrc,
                    upc: variant.upc,
                    isPlayable: Boolean(variant.previewUrl ?? variant.streamUrl),
                    streamType: variant.streamType,
                    streamUrl: variant.streamUrl,
                    streamExpiresAt: variant.streamExpiresAt ? new Date(variant.streamExpiresAt) : undefined,
                    title: variant.title,
                    artist: variant.artist,
                    coverUrl: variant.coverUrl ?? undefined
                },
                create: {
                    releaseItemId: releaseItemId,
                    sourceProvider: variant.sourceProvider,
                    sourceId: variant.sourceId,
                    url: variant.url,
                    provider: variant.provider ?? variant.sourceProvider,
                    providerId: variant.providerId ?? variant.sourceId,
                    externalUrl: variant.externalUrl ?? variant.url,
                    durationMs: variant.durationMs,
                    isrc: variant.isrc,
                    upc: variant.upc,
                    isPlayable: Boolean(variant.previewUrl ?? variant.streamUrl),
                    streamType: variant.streamType,
                    streamUrl: variant.streamUrl,
                    streamExpiresAt: variant.streamExpiresAt ? new Date(variant.streamExpiresAt) : undefined,
                    title: variant.title,
                    artist: variant.artist,
                    coverUrl: variant.coverUrl ?? undefined
                }
            });
        }

        return releaseItemId;
    });
}

export async function logMergeDecisions(logs: ReleaseMergeLogDTO[]) {
    if (logs.length === 0) return;

    try {
        // Use Prisma createMany to batch insert logs
        await prisma.releaseMergeLog.createMany({
            data: logs.map(l => ({
                sourceIdA: l.sourceIdA,
                sourceIdB: l.sourceIdB,
                confidenceScore: l.confidenceScore,
            })),
            skipDuplicates: true // Avoid repeating logs if the same search runs
        });
    } catch (e) {
        // Ignore DB failure for logs
    }
}
