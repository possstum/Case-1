import { prisma } from "@/lib/prisma";
import { redis } from "@/lib/redis";
import {
    getAppleMusicDeveloperToken,
    getCatalogProviderEnvStatus,
    getDatabaseUrl,
    getEnabledCatalogProviders,
    isCatalogProviderEnabled,
    getSpotifyCredentials,
    getYouTubeApiKey,
} from "@/lib/config/runtimeEnv";
import { CatalogProvider } from "@/lib/contracts/domain";
import { logger } from "@/lib/observability/logger";

export type ServiceStatus = "ok" | "degraded" | "down";

type ServiceCheck = {
    status: ServiceStatus;
    latencyMs: number;
    message?: string;
    detail?: string;
};

type ProviderProbeCheck = {
    status: ServiceStatus | "disabled";
    latencyMs: number;
    message: string;
    detail?: string;
};

export type RuntimeDoctorReport = {
    status: ServiceStatus;
    timestamp: string;
    version: string;
    context: {
        databaseUrlHost: string | null;
    };
    services: {
        database: ServiceCheck;
        redis: ServiceCheck;
        catalogPrimaryProviders: {
            status: "ok" | "degraded";
            recommendation: string | null;
            providers: {
                spotify: ReturnType<typeof getCatalogProviderEnvStatus>["spotify"];
                apple_music: ReturnType<typeof getCatalogProviderEnvStatus>["appleMusic"];
            };
        };
        catalogFallbackProviders: {
            status: "ok" | "degraded";
            providers: {
                youtube: ReturnType<typeof getCatalogProviderEnvStatus>["youtube"];
                yandex: ReturnType<typeof getCatalogProviderEnvStatus>["yandex"];
            };
        };
    };
    probes?: {
        spotify: ProviderProbeCheck;
        apple_music: ProviderProbeCheck;
        youtube: ProviderProbeCheck;
    };
    recommendations: string[];
};

function toErrorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    return String(error);
}

function trimDetail(input: string | null | undefined, max = 400): string | undefined {
    if (!input) return undefined;
    const clean = input.trim();
    if (!clean) return undefined;
    return clean.length > max ? `${clean.slice(0, max)}...` : clean;
}

function parseYouTubeApiError(raw: string | null | undefined): {
    reason?: string;
    message?: string;
    detail?: string;
} {
    const body = raw?.trim();
    if (!body) return {};
    const detail = trimDetail(body, 800);
    if (!detail) return {};

    try {
        const parsed = JSON.parse(body) as {
            error?: {
                message?: string;
                errors?: Array<{
                    reason?: string;
                    message?: string;
                }>;
            };
        };
        const first = parsed.error?.errors?.[0];
        return {
            reason: first?.reason,
            message: first?.message ?? parsed.error?.message,
            detail,
        };
    } catch {
        return { detail };
    }
}

function disabledProbe(message: string): ProviderProbeCheck {
    return {
        status: "disabled",
        latencyMs: 0,
        message,
    };
}

async function fetchWithTimeout(
    url: string,
    init: RequestInit = {},
    timeoutMs = 6000
): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
        return await fetch(url, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(timeoutId);
    }
}

function databaseHostFromUrl(url: string | null): string | null {
    if (!url) return null;

    try {
        return new URL(url).hostname;
    } catch {
        return null;
    }
}

async function checkDatabase(): Promise<ServiceCheck> {
    const startedAt = Date.now();

    try {
        await prisma.$queryRaw`SELECT 1`;
        return {
            status: "ok",
            latencyMs: Date.now() - startedAt,
        };
    } catch (error) {
        return {
            status: "down",
            latencyMs: Date.now() - startedAt,
            message: "DATABASE_CONNECTION_FAILED",
            detail: process.env.NODE_ENV !== "production" ? toErrorMessage(error) : undefined,
        };
    }
}

async function checkRedis(): Promise<ServiceCheck> {
    const startedAt = Date.now();
    const probeKey = `doctor:redis:${crypto.randomUUID()}`;

    try {
        await redis.setex(probeKey, 30, "1");
        const roundtripValue = await redis.get(probeKey);
        await redis.del(probeKey);

        if (roundtripValue !== "1") {
            throw new Error("Redis roundtrip probe failed");
        }

        return {
            status: "ok",
            latencyMs: Date.now() - startedAt,
        };
    } catch (error) {
        return {
            status: "down",
            latencyMs: Date.now() - startedAt,
            message: "REDIS_CONNECTION_FAILED",
            detail: process.env.NODE_ENV !== "production" ? toErrorMessage(error) : undefined,
        };
    }
}

async function probeSpotify(): Promise<ProviderProbeCheck> {
    const startedAt = Date.now();
    if (!isCatalogProviderEnabled("spotify")) {
        return disabledProbe("SPOTIFY_DISABLED_BY_ENABLED_SOURCES");
    }
    const { clientId, clientSecret } = getSpotifyCredentials();

    if (!clientId || !clientSecret) {
        return {
            status: "degraded",
            latencyMs: Date.now() - startedAt,
            message: "MISSING_SPOTIFY_CREDENTIALS",
            detail: [
                !clientId ? "SPOTIFY_CLIENT_ID" : "",
                !clientSecret ? "SPOTIFY_CLIENT_SECRET" : "",
            ].filter(Boolean).join(", "),
        };
    }

    try {
        const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

        const tokenResponse = await fetchWithTimeout("https://accounts.spotify.com/api/token", {
            method: "POST",
            headers: {
                Authorization: `Basic ${basicAuth}`,
                "Content-Type": "application/x-www-form-urlencoded",
            },
            body: "grant_type=client_credentials",
        });

        if (!tokenResponse.ok) {
            const detail = trimDetail(await tokenResponse.text());
            return {
                status: "degraded",
                latencyMs: Date.now() - startedAt,
                message: "SPOTIFY_TOKEN_REQUEST_FAILED",
                detail,
            };
        }

        const tokenData = await tokenResponse.json() as { access_token?: string };
        if (!tokenData.access_token) {
            return {
                status: "degraded",
                latencyMs: Date.now() - startedAt,
                message: "SPOTIFY_TOKEN_MISSING_IN_RESPONSE",
            };
        }

        const searchUrl = new URL("https://api.spotify.com/v1/search");
        searchUrl.searchParams.set("q", "test");
        searchUrl.searchParams.set("type", "track");
        searchUrl.searchParams.set("limit", "1");

        const searchResponse = await fetchWithTimeout(searchUrl.toString(), {
            headers: {
                Authorization: `Bearer ${tokenData.access_token}`,
            },
        });

        if (!searchResponse.ok) {
            const detail = trimDetail(await searchResponse.text());
            const message = detail?.toLowerCase().includes("premium subscription required")
                ? "SPOTIFY_APP_OWNER_PREMIUM_REQUIRED"
                : "SPOTIFY_SEARCH_FAILED";

            return {
                status: "degraded",
                latencyMs: Date.now() - startedAt,
                message,
                detail,
            };
        }

        return {
            status: "ok",
            latencyMs: Date.now() - startedAt,
            message: "SPOTIFY_OK",
        };
    } catch (error) {
        return {
            status: "degraded",
            latencyMs: Date.now() - startedAt,
            message: "SPOTIFY_PROBE_ERROR",
            detail: trimDetail(toErrorMessage(error)),
        };
    }
}

async function probeAppleMusic(): Promise<ProviderProbeCheck> {
    const startedAt = Date.now();
    if (!isCatalogProviderEnabled("apple_music")) {
        return disabledProbe("APPLE_MUSIC_DISABLED_BY_ENABLED_SOURCES");
    }
    const token = getAppleMusicDeveloperToken();

    if (!token) {
        return {
            status: "degraded",
            latencyMs: Date.now() - startedAt,
            message: "MISSING_APPLE_MUSIC_TOKEN",
            detail: "APPLE_MUSIC_DEV_TOKEN or APPLE_MUSIC_DEVELOPER_TOKEN",
        };
    }

    try {
        const url = new URL("https://api.music.apple.com/v1/catalog/us/search");
        url.searchParams.set("term", "test");
        url.searchParams.set("types", "songs");
        url.searchParams.set("limit", "1");

        const response = await fetchWithTimeout(url.toString(), {
            headers: {
                Authorization: `Bearer ${token}`,
            },
        });

        if (!response.ok) {
            const detail = trimDetail(await response.text());
            return {
                status: "degraded",
                latencyMs: Date.now() - startedAt,
                message: "APPLE_MUSIC_SEARCH_FAILED",
                detail,
            };
        }

        return {
            status: "ok",
            latencyMs: Date.now() - startedAt,
            message: "APPLE_MUSIC_OK",
        };
    } catch (error) {
        return {
            status: "degraded",
            latencyMs: Date.now() - startedAt,
            message: "APPLE_MUSIC_PROBE_ERROR",
            detail: trimDetail(toErrorMessage(error)),
        };
    }
}

async function probeYouTube(): Promise<ProviderProbeCheck> {
    const startedAt = Date.now();
    if (!isCatalogProviderEnabled("youtube")) {
        return disabledProbe("YOUTUBE_DISABLED_BY_ENABLED_SOURCES");
    }
    const key = getYouTubeApiKey();

    if (!key) {
        return {
            status: "degraded",
            latencyMs: Date.now() - startedAt,
            message: "YOUTUBE_API_KEY_MISSING",
            detail: "YOUTUBE_API_KEY",
        };
    }

    try {
        const endpoint = "/youtube/v3/videos";
        const probeVideoId = "dQw4w9WgXcQ";
        const url = new URL(`https://www.googleapis.com${endpoint}`);
        url.searchParams.set("part", "contentDetails");
        url.searchParams.set("id", probeVideoId);
        url.searchParams.set("key", key);

        logger.info("Doctor YouTube probe request", {
            integration: "youtube",
            endpoint,
            params: {
                part: "contentDetails",
                id: probeVideoId,
            },
        });

        const response = await fetchWithTimeout(url.toString());
        if (!response.ok) {
            const raw = await response.text();
            const parsedError = parseYouTubeApiError(raw);
            const message = parsedError.reason === "quotaExceeded"
                ? "YOUTUBE_QUOTA_EXCEEDED"
                : `YOUTUBE_PROBE_HTTP_${response.status}`;
            const detail = trimDetail(
                JSON.stringify({
                    endpoint,
                    params: {
                        part: "contentDetails",
                        id: probeVideoId,
                    },
                    httpStatus: response.status,
                    reason: parsedError.reason ?? null,
                    message: parsedError.message ?? null,
                }),
                800
            );

            logger.warn("Doctor YouTube probe failed", {
                integration: "youtube",
                endpoint,
                params: {
                    part: "contentDetails",
                    id: probeVideoId,
                },
                httpStatus: response.status,
                errorReason: parsedError.reason ?? null,
                errorMessage: parsedError.message ?? null,
            });

            return {
                status: "degraded",
                latencyMs: Date.now() - startedAt,
                message,
                detail,
            };
        }

        return {
            status: "ok",
            latencyMs: Date.now() - startedAt,
            message: "YOUTUBE_OK",
        };
    } catch (error) {
        logger.warn("Doctor YouTube probe exception", {
            integration: "youtube",
            endpoint: "/youtube/v3/videos",
            params: {
                part: "contentDetails",
            },
            errorMessage: toErrorMessage(error),
        });
        return {
            status: "degraded",
            latencyMs: Date.now() - startedAt,
            message: "YOUTUBE_PROBE_ERROR",
            detail: trimDetail(toErrorMessage(error)),
        };
    }
}

function uniqueRows(rows: string[]): string[] {
    return Array.from(new Set(rows));
}

export async function buildRuntimeDoctorReport(input?: {
    probeProviders?: boolean;
}): Promise<RuntimeDoctorReport> {
    const probeProviders = input?.probeProviders ?? false;

    const [database, redisHealth] = await Promise.all([
        checkDatabase(),
        checkRedis(),
    ]);

    const providers = getCatalogProviderEnvStatus();
    const enabledProviders = new Set(getEnabledCatalogProviders());
    const primaryGroup: CatalogProvider[] = ["spotify", "apple_music"];
    const fallbackGroup: CatalogProvider[] = ["youtube", "yandex"];

    const providerHealth: Record<CatalogProvider, boolean> = {
        spotify: !providers.spotify.enabled || providers.spotify.configured,
        apple_music: !providers.appleMusic.enabled || providers.appleMusic.configured,
        youtube: !providers.youtube.enabled || providers.youtube.configured,
        yandex: !providers.yandex.enabled || providers.yandex.configured,
    };

    let probes: RuntimeDoctorReport["probes"] | undefined;

    if (probeProviders) {
        const [spotify, appleMusic, youtube] = await Promise.all([
            probeSpotify(),
            probeAppleMusic(),
            probeYouTube(),
        ]);

        probes = {
            spotify,
            apple_music: appleMusic,
            youtube,
        };

        providerHealth.spotify = !providers.spotify.enabled || spotify.status === "ok";
        providerHealth.apple_music = !providers.appleMusic.enabled || appleMusic.status === "ok";
        providerHealth.youtube = !providers.youtube.enabled || youtube.status === "ok";
        providerHealth.yandex = !providers.yandex.enabled || providers.yandex.configured;
    }

    const primaryEnabledProviders = primaryGroup.filter((provider) => enabledProviders.has(provider));
    const fallbackEnabledProviders = fallbackGroup.filter((provider) => enabledProviders.has(provider));

    const primaryCatalogOk = primaryEnabledProviders.length === 0
        || primaryEnabledProviders.every((provider) => providerHealth[provider]);
    const fallbackCatalogOk = fallbackEnabledProviders.length === 0
        || fallbackEnabledProviders.every((provider) => providerHealth[provider]);
    const enabledCatalogOk = Array.from(enabledProviders).every((provider) => providerHealth[provider]);

    const status: ServiceStatus = database.status === "ok" && redisHealth.status === "ok"
        ? (enabledCatalogOk ? "ok" : "degraded")
        : "down";

    const databaseUrl = getDatabaseUrl();
    const recommendations = uniqueRows([
        database.status !== "ok"
            ? "Check DATABASE_URL connectivity and ensure PostgreSQL is reachable from the app runtime."
            : "",
        redisHealth.status !== "ok"
            ? "Check REDIS_URL connectivity and Redis availability."
            : "",
        providers.spotify.enabled && !providerHealth.spotify
            ? "Spotify is enabled but unhealthy. Configure SPOTIFY_CLIENT_ID/SPOTIFY_CLIENT_SECRET or remove spotify from ENABLED_SOURCES."
            : "",
        providers.appleMusic.enabled && !providerHealth.apple_music
            ? "Apple Music is enabled but unhealthy. Configure APPLE_MUSIC_DEV_TOKEN (or APPLE_MUSIC_DEVELOPER_TOKEN) or remove apple_music from ENABLED_SOURCES."
            : "",
        providers.youtube.enabled && !providerHealth.youtube
            ? "YouTube is enabled but unhealthy. Configure YOUTUBE_API_KEY or remove youtube_music from ENABLED_SOURCES."
            : "",
        providers.yandex.enabled && !providerHealth.yandex
            ? "Yandex Music is enabled but unhealthy. Check Yandex integration runtime settings."
            : "",
        databaseUrl && /localhost|127\.0\.0\.1/.test(databaseUrl)
            ? "If running in Docker, avoid localhost DB host; use service DNS (e.g. postgres_prod) via WEB_DATABASE_URL."
            : "",
        providers.spotify.enabled
            && probes?.spotify.status === "degraded"
            && probes.spotify.message === "SPOTIFY_APP_OWNER_PREMIUM_REQUIRED"
            ? "Spotify app owner account lacks required plan for this endpoint; use another provider or update Spotify account/app configuration."
            : "",
    ].filter(Boolean));

    return {
        status,
        timestamp: new Date().toISOString(),
        version: process.env.npm_package_version || "1.0.0",
        context: {
            databaseUrlHost: databaseHostFromUrl(databaseUrl),
        },
        services: {
            database,
            redis: redisHealth,
            catalogPrimaryProviders: {
                status: primaryCatalogOk ? "ok" : "degraded",
                recommendation: primaryCatalogOk
                    ? null
                    : "Fix enabled primary providers (spotify/apple_music) or disable them via ENABLED_SOURCES.",
                providers: {
                    spotify: providers.spotify,
                    apple_music: providers.appleMusic,
                },
            },
            catalogFallbackProviders: {
                status: fallbackCatalogOk ? "ok" : "degraded",
                providers: {
                    youtube: providers.youtube,
                    yandex: providers.yandex,
                },
            },
        },
        probes,
        recommendations,
    };
}
