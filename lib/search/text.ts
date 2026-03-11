import cyrillicToTranslit from "cyrillic-to-translit-js";
import * as fuzzball from "fuzzball";

const transliterator = cyrillicToTranslit({ preset: "ru" });

const KEYBOARD_LAYOUT_RU_TO_EN: Record<string, string> = {
    "\u0439": "q",
    "\u0446": "w",
    "\u0443": "e",
    "\u043a": "r",
    "\u0435": "t",
    "\u043d": "y",
    "\u0433": "u",
    "\u0448": "i",
    "\u0449": "o",
    "\u0437": "p",
    "\u0445": "[",
    "\u044a": "]",
    "\u0444": "a",
    "\u044b": "s",
    "\u0432": "d",
    "\u0430": "f",
    "\u043f": "g",
    "\u0440": "h",
    "\u043e": "j",
    "\u043b": "k",
    "\u0434": "l",
    "\u0436": ";",
    "\u044d": "'",
    "\u044f": "z",
    "\u0447": "x",
    "\u0441": "c",
    "\u043c": "v",
    "\u0438": "b",
    "\u0442": "n",
    "\u044c": "m",
    "\u0431": ",",
    "\u044e": ".",
    "\u0451": "`",
};

const KEYBOARD_LAYOUT_EN_TO_RU = Object.fromEntries(
    Object.entries(KEYBOARD_LAYOUT_RU_TO_EN).map(([ru, en]) => [en, ru])
) as Record<string, string>;

const FUZZBALL_OPTIONS = {
    full_process: false,
    force_ascii: false,
    collapseWhitespace: true,
};

export const TEXT_FUZZY_THRESHOLDS = {
    // Conservative strict threshold to avoid unrelated matches in artist filtering.
    MIN_SCORE_STRICT: 86,
    // Fallback threshold to keep typo/translit tolerance without opening broad matches.
    MIN_SCORE_FALLBACK: 74,
} as const;

export interface ExpandQueryVariantsOptions {
    aliases?: string[][];
    includeKeyboardLayout?: boolean;
    maxVariants?: number;
}

export type FuzzyScoreMode = "combined" | "token_set" | "partial";

export interface FuzzyScoreOptions {
    mode?: FuzzyScoreMode;
}

export function normalizeText(value: string): string {
    return value
        .normalize("NFKC")
        .toLowerCase()
        .replace(/\u0451/g, "\u0435")
        .replace(/[^\p{L}\p{N}\s]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function applyKeyboardLayout(value: string, map: Record<string, string>): string {
    let changed = false;
    let output = "";

    for (const char of value) {
        const replacement = map[char];
        if (replacement) {
            output += replacement;
            changed = true;
            continue;
        }

        output += char;
    }

    return changed ? output : value;
}

function buildAliasLookup(aliasGroups: string[][]): Map<string, string[]> {
    const map = new Map<string, string[]>();

    for (const group of aliasGroups) {
        const normalizedGroup = group.map((alias) => normalizeText(alias)).filter(Boolean);
        if (normalizedGroup.length === 0) continue;

        for (const alias of normalizedGroup) {
            map.set(alias, normalizedGroup);
        }
    }

    return map;
}

function expandAliasVariants(normalizedQuery: string, lookup: Map<string, string[]>): string[] {
    const direct = lookup.get(normalizedQuery);
    if (direct) return direct;
    if (!normalizedQuery.includes(" ")) return [];

    const parts = normalizedQuery.split(" ");
    const expanded = new Set<string>([normalizedQuery]);

    for (let i = 0; i < parts.length; i++) {
        const group = lookup.get(parts[i]);
        if (!group) continue;

        for (const alias of group) {
            const copy = [...parts];
            copy[i] = alias;
            expanded.add(copy.join(" "));
        }
    }

    return Array.from(expanded);
}

export function expandQueryVariants(value: string, options: ExpandQueryVariantsOptions = {}): string[] {
    const maxVariants = Math.max(1, options.maxVariants ?? 24);
    const includeKeyboardLayout = Boolean(options.includeKeyboardLayout);
    const aliases = options.aliases ?? [];

    const raw = value.trim();
    const normalized = normalizeText(raw);
    if (!raw && !normalized) return [];

    const aliasLookup = aliases.length > 0 ? buildAliasLookup(aliases) : null;
    const variants: string[] = [];
    const seen = new Set<string>();

    const pushRaw = (candidate: string) => {
        const trimmed = candidate.trim();
        if (!trimmed || seen.has(trimmed)) return;
        seen.add(trimmed);
        variants.push(trimmed);
    };

    const pushNormalized = (candidate: string) => {
        const normalizedCandidate = normalizeText(candidate);
        if (!normalizedCandidate) return;
        pushRaw(normalizedCandidate);
    };

    pushRaw(raw);
    pushNormalized(raw);

    const expansionPool = new Set<string>([normalized]);

    if (aliasLookup) {
        for (const alias of expandAliasVariants(normalized, aliasLookup)) {
            expansionPool.add(alias);
        }
    }

    for (const source of expansionPool) {
        pushNormalized(source);
        pushNormalized(transliterator.transform(source));
        pushNormalized(transliterator.reverse(source));

        if (includeKeyboardLayout) {
            pushNormalized(applyKeyboardLayout(source, KEYBOARD_LAYOUT_RU_TO_EN));
            pushNormalized(applyKeyboardLayout(source, KEYBOARD_LAYOUT_EN_TO_RU));
        }
    }

    return variants.slice(0, maxVariants);
}

export function fuzzyScore(left: string, right: string, options: FuzzyScoreOptions = {}): number {
    const normalizedLeft = normalizeText(left);
    const normalizedRight = normalizeText(right);
    if (!normalizedLeft || !normalizedRight) return 0;

    const tokenSet = fuzzball.token_set_ratio(normalizedLeft, normalizedRight, FUZZBALL_OPTIONS);
    const partial = fuzzball.partial_ratio(normalizedLeft, normalizedRight, FUZZBALL_OPTIONS);

    if (options.mode === "token_set") return tokenSet;
    if (options.mode === "partial") return partial;
    return Math.max(tokenSet, partial);
}
