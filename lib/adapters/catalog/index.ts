import { ProviderAdapter } from "@/lib/contracts/adapters";
import { CatalogProvider } from "@/lib/contracts/domain";
import { appleAdapter } from "@/lib/adapters/catalog/appleAdapter";
import { spotifyAdapter } from "@/lib/adapters/catalog/spotifyAdapter";
import { youtubeAdapter } from "@/lib/adapters/catalog/youtubeAdapter";
import { yandexAdapter } from "@/lib/adapters/catalog/yandexAdapter";
import { getEnabledCatalogProviders } from "@/lib/config/runtimeEnv";

const adapters: Record<CatalogProvider, ProviderAdapter> = {
    spotify: spotifyAdapter,
    apple_music: appleAdapter,
    youtube: youtubeAdapter,
    yandex: yandexAdapter,
};

export function getCatalogAdapter(provider: CatalogProvider): ProviderAdapter {
    return adapters[provider];
}

const SOURCE_ALIAS_TO_PROVIDER: Record<string, CatalogProvider> = {
    spotify: "spotify",
    apple: "apple_music",
    apple_music: "apple_music",
    youtube: "youtube",
    youtube_music: "youtube",
    yandex: "yandex",
    yandex_music: "yandex",
};

function parseCatalogSources(input: string): CatalogProvider[] {
    const parsed = input
        .split(",")
        .map((value) => value.trim().toLowerCase())
        .map((value) => SOURCE_ALIAS_TO_PROVIDER[value])
        .filter((value): value is CatalogProvider => Boolean(value));

    return Array.from(new Set(parsed));
}

export function resolveCatalogSources(
    input: string,
    options?: { enabledProviders?: CatalogProvider[] }
): CatalogProvider[] {
    const enabledProviders = (() => {
        const providers = options?.enabledProviders ?? getEnabledCatalogProviders();
        return Array.from(new Set(providers));
    })();

    if (!input || input.trim().toLowerCase() === "all") {
        return [...enabledProviders];
    }

    const parsed = parseCatalogSources(input);
    if (parsed.length === 0) {
        return [...enabledProviders];
    }

    const enabledSet = new Set(enabledProviders);
    const intersected = parsed.filter((provider) => enabledSet.has(provider));
    return intersected.length > 0 ? intersected : [...enabledProviders];
}
