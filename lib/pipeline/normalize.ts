/**
 * Pipeline Step 1: Normalization
 * Consolidates messy song titles, artists, and albums into a canonical string for deduplication.
 */

export interface NormalizeInput {
    title: string;
    artist: string;
    album?: string;
}

export interface NormalizeOutput {
    titleCanonical: string;
    artistCanonical: string;
    albumCanonical: string | null;
    variantTags: string[]; // e.g. "live", "remaster", "acoustic"
}

// Known variants we want to extract
const VARIANTS = ["live", "remaster", "remastered", "explicit", "acoustic", "instrumental", "radio edit", "extended", "mix", "remix", "cover", "version", "edition", "official video", "music video", "lyric video", "video"];

/**
 * Standardize text:
 * 1. NFKC Unicode normalization (e.g., ﬁ -> fi)
 * 2. Lowercase
 */
function basicNormalize(text: string): string {
    if (!text) return "";
    return text.normalize("NFKC").toLowerCase();
}

/**
 * Normalizes artist groupings and "feat." variations.
 * E.g., "Artist A feat. Artist B" -> "artist a ft artist b"
 */
function normalizeFeat(text: string): string {
    // Replace featuring variations with a standard "ft"
    return text.replace(/\b(featuring|feat\.|feat|ft\.)\b/g, "ft");
}

/**
 * Extracts and removes variants based on typical patterns:
 * e.g., "Song Name (2009 Remaster)", "Song - Live at Wembley"
 * Returns the cleaned text and the found tags.
 */
function extractVariants(text: string): { cleaned: string; tags: string[] } {
    let cleaned = text;
    const tags = new Set<string>();

    // Extract variants enclosed in parentheses or brackets: (Live), [Remastered]
    const bracketRegex = /[\(\[]([^()\[\]]+)[\)\]]/g;

    // We need to continuously parse because replacing changes the string
    let match;
    while ((match = bracketRegex.exec(cleaned)) !== null) {
        const inside = match[1];
        let matchedVariant = false;

        for (const v of VARIANTS) {
            const vRegex = new RegExp(`\\b${v}\\b`, "i");
            if (vRegex.test(inside)) {
                // We add the variant keyword itself (e.g. 'acoustic', 'version')
                tags.add(v.replace("remastered", "remaster"));
                matchedVariant = true;
            }
        }

        if (matchedVariant) {
            // Remove this bracket block from the title
            cleaned = cleaned.replace(match[0], "");
            // Reset regex index because the string length changed
            bracketRegex.lastIndex = 0;
        }
    }

    const cleanedTags = new Set(Array.from(tags).filter(t => t !== "")); // Remove empty tags

    // Extract variants following a dash: "Song - Remastered 2009"
    const dashParts = cleaned.split("-");
    if (dashParts.length > 1) {
        const possibleVariantPart = dashParts[dashParts.length - 1].trim();
        for (const v of VARIANTS) {
            const vRegex = new RegExp(`\\b${v}\\b`, "i");
            if (vRegex.test(possibleVariantPart)) {
                cleanedTags.add(v.replace("remastered", "remaster")); // add the keyword
                // Remove the dash part
                dashParts.pop();
                cleaned = dashParts.join("-");
                break;
            }
        }
    }

    return { cleaned, tags: Array.from(cleanedTags).filter(t => t !== "").sort() };
}

/**
 * Removes punctuation and excess whitespace.
 * Typically used after extracting important symbols like brackets/dashes.
 */
function removePunctuation(text: string): string {
    return text
        .replace(/[^\w\sа-яё]/gi, "") // Keep alphanumeric, spaces, and Cyrillic
        .replace(/\s+/g, " ")         // Collapse multiple spaces
        .trim();
}

/**
 * Main function: Canonicalizes an input entity
 */
export function normalizeEntity({ title, artist, album }: NormalizeInput): NormalizeOutput {
    const normArtist = basicNormalize(artist);
    const normTitle = basicNormalize(title);
    const normAlbum = album ? basicNormalize(album) : "";

    // 1. Extract variants from Title (and Album optionally, but mainly Title)
    const titleExtract = extractVariants(normTitle);
    const albumExtract = extractVariants(normAlbum);

    const mergedTags = new Set([...titleExtract.tags, ...albumExtract.tags]);

    // 2. Normalize Feat and Punctuation
    const artistCanonical = removePunctuation(normalizeFeat(normArtist));
    const titleCanonical = removePunctuation(normalizeFeat(titleExtract.cleaned));
    const albumCanonical = normAlbum ? removePunctuation(normalizeFeat(albumExtract.cleaned)) : null;

    return {
        titleCanonical,
        artistCanonical,
        albumCanonical,
        variantTags: Array.from(mergedTags).sort(),
    };
}
