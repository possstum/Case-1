/**
 * Pipeline Step 3: Deduplication & Merge
 * Groups identical ReleaseSourceVariants into unified ReleaseItems.
 */

import { NormalizedReleaseVariant } from "@/types/integration";
import { normalizeEntity } from "./normalize";
import { computeMergeScore } from "./scoring";

// Optionally connect to Prisma inside an async job, 
// for now we'll mock the Prisma write for the MergeLog or just return it in a DTO
export interface ReleaseMergeLogDTO {
    sourceIdA: string;
    sourceIdB: string;
    confidenceScore: number;
    decision: "MERGED" | "TENTATIVE" | "SEPARATE";
}

export interface UnifiedReleaseItem {
    id: string; // Temporary or DB c-uid
    canonicalTitle: string;
    canonicalArtist: string;
    coverUrl: string | null;
    variants: NormalizedReleaseVariant[];
    releaseType?: "track" | "album" | "artist";
}

export interface DedupeResult {
    items: UnifiedReleaseItem[];
    logs: ReleaseMergeLogDTO[];
}

export function deduplicateVariants(variants: NormalizedReleaseVariant[]): DedupeResult {
    const items: UnifiedReleaseItem[] = [];
    const logs: ReleaseMergeLogDTO[] = [];

    // 1. Pre-process and normalize all variants for easy comparison
    const processed = variants.map(v => ({
        variant: v,
        norm: normalizeEntity({ title: v.title, artist: v.artist, album: undefined })
    }));

    // 2. Clustering algorithm (Greedy approach for now)
    for (const current of processed) {
        let merged = false;

        for (const cluster of items) {
            const currentType = current.variant.releaseType;
            const clusterType = cluster.releaseType ?? cluster.variants[0]?.releaseType;

            if (currentType && clusterType && currentType !== clusterType) {
                continue;
            }

            // 1. Exact Global Identifier Matching (ISRC / UPC)
            const currentIsrc = current.variant.isrc;
            const currentUpc = current.variant.upc;

            const clusterIsrcs = new Set(cluster.variants.map(v => v.isrc).filter(Boolean));
            const clusterUpcs = new Set(cluster.variants.map(v => v.upc).filter(Boolean));

            if ((currentIsrc && clusterIsrcs.has(currentIsrc)) ||
                (currentUpc && clusterUpcs.has(currentUpc))) {

                cluster.variants.push(current.variant);
                cluster.releaseType = cluster.releaseType ?? current.variant.releaseType;
                logs.push({
                    sourceIdA: cluster.variants[0].sourceId,
                    sourceIdB: current.variant.sourceId,
                    confidenceScore: 1.0, // EXACT Match via ID
                    decision: "MERGED"
                });
                merged = true;
                break;
            }

            // 2. Fuzzy Matching fallback
            const clusterBase = cluster.variants[0];
            const clusterNorm = normalizeEntity({
                title: clusterBase?.title ?? cluster.canonicalTitle,
                artist: clusterBase?.artist ?? cluster.canonicalArtist,
                album: undefined,
            });
            const score = computeMergeScore({
                titleA: current.norm.titleCanonical,
                artistA: current.norm.artistCanonical,
                titleB: clusterNorm.titleCanonical,
                artistB: clusterNorm.artistCanonical,
                tagsA: current.norm.variantTags,
                tagsB: clusterNorm.variantTags
            });

            if (score.confidence === "EXACT" || score.confidence === "HIGH") {
                let durationPass = true;
                let yearPass = true;

                const baseVariant = cluster.variants[0];

                // Duration Difference Constraint (<= 3000 ms)
                if (current.variant.durationMs && baseVariant.durationMs) {
                    if (Math.abs(current.variant.durationMs - baseVariant.durationMs) > 3000) {
                        durationPass = false;
                    }
                }

                // Release Year Difference Constraint (<= 1 year)
                if (current.variant.releaseYear && baseVariant.releaseYear) {
                    if (Math.abs(current.variant.releaseYear - baseVariant.releaseYear) > 1) {
                        yearPass = false;
                    }
                }

                if (durationPass && yearPass) {
                    cluster.variants.push(current.variant);
                    cluster.releaseType = cluster.releaseType ?? current.variant.releaseType;
                    logs.push({
                        sourceIdA: baseVariant.sourceId,
                        sourceIdB: current.variant.sourceId,
                        confidenceScore: score.totalScore,
                        decision: "MERGED"
                    });
                    merged = true;
                    break;
                } else {
                    logs.push({
                        sourceIdA: baseVariant.sourceId,
                        sourceIdB: current.variant.sourceId,
                        confidenceScore: score.totalScore,
                        decision: "SEPARATE" // Failed physics checks
                    });
                }
            } else if (score.confidence === "LOW") {
                logs.push({
                    sourceIdA: cluster.variants[0].sourceId,
                    sourceIdB: current.variant.sourceId,
                    confidenceScore: score.totalScore,
                    decision: "TENTATIVE"
                });
            }
        }

        if (!merged) {
            // Create new cluster
            items.push({
                id: `temp_${Math.random().toString(36).substr(2, 9)}`,
                canonicalTitle: current.norm.titleCanonical,
                canonicalArtist: current.norm.artistCanonical,
                // Prefer Spotify or Apple cover if available, fallback to whatever is first
                coverUrl: current.variant.coverUrl,
                variants: [current.variant],
                releaseType: current.variant.releaseType,
            });
        }
    }

    // 3. Post-process: Pick the best coverUrl for the cluster 
    // (e.g., Spotify > Apple Music > Yandex > YouTube)
    for (const cluster of items) {
        const bestVariantPrio = cluster.variants.sort((a, b) => {
            const prio: Record<string, number> = { "spotify": 1, "apple_music": 2, "yandex": 3, "youtube": 4 };
            return (prio[a.sourceProvider] || 5) - (prio[b.sourceProvider] || 5);
        });
        const bestCover = bestVariantPrio.find(v => v.coverUrl);
        if (bestCover) cluster.coverUrl = bestCover.coverUrl;
    }

    return { items, logs };
}
