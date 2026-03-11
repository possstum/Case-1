/**
 * Pipeline Step 2: Scoring
 * Determines the similarity between two normalized music entities.
 */

import { fuzzy } from "fast-fuzzy";

export interface ScoringInput {
    titleA: string;
    artistA: string;
    titleB: string;
    artistB: string;
    // Variants from step 1
    tagsA?: string[];
    tagsB?: string[];
}

export interface ScoreBreakdown {
    titleScore: number;    // 0 to 1
    artistScore: number;   // 0 to 1
    variantPenalty: number; // e.g. -0.1 if A is "live" and B is not
    totalScore: number;    // 0 to 1
    confidence: "EXACT" | "HIGH" | "LOW" | "NO_MATCH";
}

// Configurable Scoring Thresholds
const WEIGHT_TITLE = 0.6;
const WEIGHT_ARTIST = 0.4;

const THRESHOLD_EXACT = 0.95;
const THRESHOLD_HIGH = 0.85;
const THRESHOLD_LOW = 0.70; // Anything below this is NO_MATCH

/**
 * Calculates a standard 0-1 similarity score using fast-fuzzy.
 * Fast-fuzzy handles typos and slight transpositions very well.
 */
export function calculateSimilarity(str1: string, str2: string): number {
    if (!str1 && !str2) return 1.0;
    if (!str1 || !str2) return 0.0;
    if (str1 === str2) return 1.0;

    // fuzzy() returns between 0 and 1
    return fuzzy(str1, str2);
}

/**
 * Compares two arrays of tags for strict equality or subset matching.
 * Returns a penalty (negative number) if they don't match conceptually.
 * E.g., comparing a "live" version to a normal version should penalize heavily.
 */
function calculateVariantPenalty(tagsA: string[] = [], tagsB: string[] = []): number {
    if (tagsA.length === 0 && tagsB.length === 0) return 0.0;

    const setA = new Set(tagsA);
    const setB = new Set(tagsB);

    // If one has "live" and the other doesn't, that's a different track usually
    // For deduplication, mixing live and studio is bad.
    const criticalTags = ["live", "acoustic", "instrumental", "remix", "cover", "extended"];

    for (const tag of criticalTags) {
        if (setA.has(tag) !== setB.has(tag)) {
            return -0.2; // Huge penalty for mixing live with studio, etc.
        }
    }

    // Minor variants like "remaster" or "explicit" can optionally mix?
    // We'll give a slight penalty so we prefer exact matches if available.
    const minorTags = ["remaster", "explicit", "radio edit", "version", "edition"];
    for (const tag of minorTags) {
        if (setA.has(tag) !== setB.has(tag)) {
            return -0.05; // Small penalty
        }
    }

    return 0.0;
}

/**
 * Evaluates two normalized items and returns a breakdown of their similarity score.
 */
export function computeMergeScore(input: ScoringInput): ScoreBreakdown {
    // 1. Calculate raw similarities
    const titleScore = calculateSimilarity(input.titleA, input.titleB);

    // For artists, if they contain multiple, fuzzy match is okay, 
    // but if one is "Linkin Park" and another is "Linkin Park ft JayZ", fuzzy score drops.
    // We will trust standard fuzzy for now as normalize step strips/standardizes "ft".
    const artistScore = calculateSimilarity(input.artistA, input.artistB);

    // 2. Compute Variant Penalty
    const variantPenalty = calculateVariantPenalty(input.tagsA, input.tagsB);

    // 3. Weighted Result
    let totalScore = (titleScore * WEIGHT_TITLE) + (artistScore * WEIGHT_ARTIST);
    totalScore = Math.max(0, totalScore + variantPenalty); // Apply penalty, floor at 0

    // 4. Assign Confidence Level
    let confidence: ScoreBreakdown["confidence"] = "NO_MATCH";

    if (totalScore >= THRESHOLD_EXACT) {
        confidence = "EXACT";
    } else if (totalScore >= THRESHOLD_HIGH) {
        confidence = "HIGH";
    } else if (totalScore >= THRESHOLD_LOW) {
        // Typically needs manual review or conservative merge
        confidence = "LOW";
    }

    return {
        titleScore,
        artistScore,
        variantPenalty,
        totalScore,
        confidence
    };
}
