import { ProviderAdapter } from "@/lib/contracts/adapters";
import { searchTracks as searchYandexTracks } from "@/lib/integrations/yandex";
import { checkPresenceSafe } from "@/lib/integrations/yandexSafe";
import { NormalizedReleaseVariant } from "@/types/integration";

function normalize(variant: NormalizedReleaseVariant): NormalizedReleaseVariant {
    return {
        ...variant,
        provider: "yandex",
        providerId: variant.sourceId,
        externalUrl: variant.url,
        isPlayable: Boolean(variant.previewUrl),
    };
}

export const yandexAdapter: ProviderAdapter = {
    provider: "yandex",

    async search(query, types, _market, limit = 10, _context) {
        if (!types.includes("track")) return [];
        const pageSize = 50;
        const maxPages = 5;
        const target = Math.max(1, Math.floor(limit));
        const rows: NormalizedReleaseVariant[] = [];
        const seen = new Set<string>();

        for (let page = 0; page < maxPages && rows.length < target; page++) {
            const pageRows = await searchYandexTracks(query, Math.min(pageSize, target - rows.length), page);
            if (pageRows.length === 0) break;
            for (const row of pageRows) {
                const key = row.providerId ?? row.sourceId;
                if (seen.has(key)) continue;
                seen.add(key);
                rows.push(row);
            }
            if (pageRows.length < pageSize) break;
        }

        return rows.slice(0, target).map(normalize);
    },

    async checkAvailability(providerId) {
        const checked = await checkPresenceSafe(providerId, false);
        return {
            status: checked.status,
            checkedAt: checked.cachedAt?.toISOString() ?? new Date().toISOString(),
            source: checked.source === "NETWORK" ? "network" : "cache",
            reason: checked.reason,
        };
    },
};
