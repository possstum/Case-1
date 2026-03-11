import { expandQueryVariants, fuzzyScore, normalizeText, TEXT_FUZZY_THRESHOLDS } from "../lib/search/text";

describe("search text utils", () => {
    test("normalizes case, punctuation, spaces and yo/e consistently", () => {
        expect(normalizeText("  \u0422\u0415\u0421\u0422, \u0401\u041b\u041a\u0410!!!  ")).toBe("\u0442\u0435\u0441\u0442 \u0435\u043b\u043a\u0430");
        expect(normalizeText("\u0442\u0435\u0441\u0442   \u0435\u043b\u043a\u0430")).toBe("\u0442\u0435\u0441\u0442 \u0435\u043b\u043a\u0430");
    });

    test("expands transliteration variants in both directions", () => {
        const cyrillicVariants = new Set(
            expandQueryVariants("\u043f\u043b\u0430\u043d\u0435\u0442\u0430", { maxVariants: 20 }).map((value) => normalizeText(value))
        );
        const latinVariants = new Set(
            expandQueryVariants("planeta", { maxVariants: 20 }).map((value) => normalizeText(value))
        );

        expect(cyrillicVariants.has("\u043f\u043b\u0430\u043d\u0435\u0442\u0430")).toBe(true);
        expect(cyrillicVariants.has("planeta")).toBe(true);
        expect(latinVariants.has("planeta")).toBe(true);
        expect(latinVariants.has("\u043f\u043b\u0430\u043d\u0435\u0442\u0430")).toBe(true);
    });

    test("gives typo-tolerant fuzzy score above fallback threshold", () => {
        const score = fuzzyScore("planeta", "plnaeta");
        expect(score).toBeGreaterThanOrEqual(TEXT_FUZZY_THRESHOLDS.MIN_SCORE_FALLBACK);
    });
});
