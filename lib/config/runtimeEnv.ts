import { CatalogProvider } from "@/lib/contracts/domain";

type EnvLookupResult = {
    value: string | null;
    matchedKey: string | null;
};

function getEnvByPriority(keys: string[]): EnvLookupResult {
    for (const key of keys) {
        const value = process.env[key]?.trim();
        if (value) {
            return { value, matchedKey: key };
        }
    }

    return { value: null, matchedKey: null };
}

export type ProviderEnvStatus = {
    status: "ENABLED" | "DISABLED";
    enabled: boolean;
    configured: boolean;
    matchedKey: string | null;
    requiredKeys: string[];
    missingKeys: string[];
};

export type CatalogSourceName = "spotify" | "apple_music" | "youtube_music" | "yandex_music";

const SOURCE_ALIAS_TO_PROVIDER: Record<string, CatalogProvider> = {
    spotify: "spotify",
    apple: "apple_music",
    apple_music: "apple_music",
    youtube: "youtube",
    youtube_music: "youtube",
    yandex: "yandex",
    yandex_music: "yandex",
};

const PROVIDER_TO_SOURCE_NAME: Record<CatalogProvider, CatalogSourceName> = {
    spotify: "spotify",
    apple_music: "apple_music",
    youtube: "youtube_music",
    yandex: "yandex_music",
};

const DEFAULT_ENABLED_SOURCES = "yandex_music,youtube_music";
const DEFAULT_ENABLED_PROVIDERS = parseCatalogProviderList(DEFAULT_ENABLED_SOURCES, "default ENABLED_SOURCES");

let cachedEnabledProviders: CatalogProvider[] | null = null;

function parseCatalogProviderList(raw: string, sourceLabel: string): CatalogProvider[] {
    const tokens = raw
        .split(",")
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);

    if (tokens.length === 0) {
        throw new Error(`Invalid ${sourceLabel}: empty provider list.`);
    }

    const invalid = tokens.filter((token) => !SOURCE_ALIAS_TO_PROVIDER[token]);
    if (invalid.length > 0) {
        throw new Error(
            `Invalid ${sourceLabel}: unsupported source(s): ${invalid.join(", ")}. `
            + "Allowed values: spotify, apple_music, apple, youtube_music, youtube, yandex_music, yandex."
        );
    }

    return Array.from(new Set(tokens.map((token) => SOURCE_ALIAS_TO_PROVIDER[token])));
}

function parseEnabledCatalogProviders(): CatalogProvider[] {
    const raw = process.env.ENABLED_SOURCES?.trim();
    if (!raw) {
        return [...DEFAULT_ENABLED_PROVIDERS];
    }

    return parseCatalogProviderList(raw, "ENABLED_SOURCES");
}

export function getEnabledCatalogProviders(): CatalogProvider[] {
    if (!cachedEnabledProviders) {
        cachedEnabledProviders = parseEnabledCatalogProviders();
    }
    return [...cachedEnabledProviders];
}

export function isCatalogProviderEnabled(provider: CatalogProvider): boolean {
    return getEnabledCatalogProviders().includes(provider);
}

export function getEnabledCatalogSourceNames(): CatalogSourceName[] {
    return getEnabledCatalogProviders().map((provider) => PROVIDER_TO_SOURCE_NAME[provider]);
}

export function getEnabledCatalogSourcesQueryValue(): string {
    return getEnabledCatalogSourceNames().join(",");
}

export function getDatabaseUrl(): string | null {
    const { value } = getEnvByPriority(["DATABASE_URL"]);
    return value;
}

export function getAppleMusicDeveloperToken(): string | null {
    const { value } = getEnvByPriority([
        "APPLE_MUSIC_DEV_TOKEN",
        "APPLE_MUSIC_DEVELOPER_TOKEN",
    ]);
    return value;
}

export function getSpotifyCredentials(): {
    clientId: string | null;
    clientSecret: string | null;
} {
    const { value: clientId } = getEnvByPriority(["SPOTIFY_CLIENT_ID"]);
    const { value: clientSecret } = getEnvByPriority(["SPOTIFY_CLIENT_SECRET"]);
    return { clientId, clientSecret };
}

export function getYouTubeApiKey(): string | null {
    const { value } = getEnvByPriority(["YOUTUBE_API_KEY"]);
    return value;
}

export function getCatalogProviderEnvStatus(): {
    spotify: ProviderEnvStatus;
    appleMusic: ProviderEnvStatus;
    youtube: ProviderEnvStatus;
    yandex: ProviderEnvStatus;
} {
    const enabledProviders = new Set(getEnabledCatalogProviders());
    const spotify = getSpotifyCredentials();
    const apple = getEnvByPriority([
        "APPLE_MUSIC_DEV_TOKEN",
        "APPLE_MUSIC_DEVELOPER_TOKEN",
    ]);
    const youtube = getEnvByPriority(["YOUTUBE_API_KEY"]);

    return {
        spotify: {
            status: enabledProviders.has("spotify") ? "ENABLED" : "DISABLED",
            enabled: enabledProviders.has("spotify"),
            configured: Boolean(spotify.clientId && spotify.clientSecret),
            matchedKey: spotify.clientId && spotify.clientSecret ? "SPOTIFY_CLIENT_ID+SPOTIFY_CLIENT_SECRET" : null,
            requiredKeys: ["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET"],
            missingKeys: [
                !spotify.clientId ? "SPOTIFY_CLIENT_ID" : "",
                !spotify.clientSecret ? "SPOTIFY_CLIENT_SECRET" : "",
            ].filter(Boolean),
        },
        appleMusic: {
            status: enabledProviders.has("apple_music") ? "ENABLED" : "DISABLED",
            enabled: enabledProviders.has("apple_music"),
            configured: Boolean(apple.value),
            matchedKey: apple.matchedKey,
            requiredKeys: ["APPLE_MUSIC_DEV_TOKEN", "APPLE_MUSIC_DEVELOPER_TOKEN"],
            missingKeys: apple.value ? [] : ["APPLE_MUSIC_DEV_TOKEN", "APPLE_MUSIC_DEVELOPER_TOKEN"],
        },
        youtube: {
            status: enabledProviders.has("youtube") ? "ENABLED" : "DISABLED",
            enabled: enabledProviders.has("youtube"),
            configured: Boolean(youtube.value),
            matchedKey: youtube.matchedKey,
            requiredKeys: ["YOUTUBE_API_KEY"],
            missingKeys: youtube.value ? [] : ["YOUTUBE_API_KEY"],
        },
        yandex: {
            status: enabledProviders.has("yandex") ? "ENABLED" : "DISABLED",
            enabled: enabledProviders.has("yandex"),
            configured: true,
            matchedKey: null,
            requiredKeys: [],
            missingKeys: [],
        },
    };
}
