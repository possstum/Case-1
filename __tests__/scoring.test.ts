import { calculateSimilarity, computeMergeScore } from "../lib/pipeline/scoring";

describe("pipeline: scoring", () => {
    describe("calculateSimilarity defaults", () => {
        test("exact match is 1.0", () => {
            expect(calculateSimilarity("hello world", "hello world")).toBe(1.0);
        });

        test("empty strings match 1.0", () => {
            expect(calculateSimilarity("", "")).toBe(1.0);
        });

        test("one empty string returns 0.0", () => {
            expect(calculateSimilarity("hello", "")).toBe(0.0);
        });

        test("close fuzzy match returns high score > 0.8", () => {
            const score = calculateSimilarity("linkin park", "linin park");
            expect(score).toBeGreaterThan(0.8);
        });
    });

    describe("computeMergeScore confidence levels", () => {
        const createInput = (titleA: string, titleB: string, artistA: string, artistB: string, tagsA: string[] = [], tagsB: string[] = []) => ({
            titleA, artistA, titleB, artistB, tagsA, tagsB
        });

        test("EXACT MATCH: identical inputs, no variants", () => {
            const input = createInput("numb", "numb", "linkin park", "linkin park");
            const res = computeMergeScore(input);
            expect(res.confidence).toBe("EXACT");
            expect(res.totalScore).toBe(1.0);
        });

        test("HIGH MATCH: minor typo in title", () => {
            // "smells lik ten spirt" vs "smells like teen spirit" drops score to exactly 0.85
            const input = createInput("smells lik ten spirt", "smells like teen spirit", "nirvana", "nirvana");
            const res = computeMergeScore(input);
            expect(res.confidence).toBe("HIGH");
            expect(res.totalScore).toBeLessThan(0.95);
            expect(res.totalScore).toBeGreaterThanOrEqual(0.85); // Matches our THRESHOLD_HIGH
        });

        test("LOW MATCH / NO_MATCH: significantly different titles", () => {
            const input = createInput("in the end", "numb", "linkin park", "linkin park");
            const res = computeMergeScore(input);
            // Artist matches perfectly (0.4 weight), title differs. Total will be around 0.4.
            expect(res.totalScore).toBeLessThan(0.70); // Matches THRESHOLD_LOW
            expect(res.confidence).toBe("NO_MATCH");
        });

        test("VARIANT PENALTY: live vs non-live version", () => {
            // "numb" exactly matches "numb", but one is a live version.
            const input = createInput("numb", "numb", "linkin park", "linkin park", ["live"], []);
            const res = computeMergeScore(input);

            // Raw score would be 1.0, but huge penalty (-0.2) applied.
            expect(res.variantPenalty).toBe(-0.2);
            // 1.0 - 0.2 = 0.8. Thus it drops from EXACT to LOW or NO_MATCH.
            expect(res.confidence).toBe("LOW"); // 0.8 is <0.85
        });

        test("VARIANT MINOR PENALTY: explicit vs non-explicit", () => {
            const input = createInput("lose yourself", "lose yourself", "eminem", "eminem", ["explicit"], []);
            const res = computeMergeScore(input);
            expect(res.variantPenalty).toBe(-0.05); // slight penalty
            expect(res.confidence).toBe("EXACT"); // 0.95 still EXACT
        });
    });
});
