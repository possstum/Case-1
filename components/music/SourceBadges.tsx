import { NormalizedReleaseVariant } from "@/types/integration";

function ProviderDot({ color, label, url }: { color: string; label: string; url?: string }) {
    const dot = (
        <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium
                border transition-colors cursor-default ${color}`}
            title={label}
        >
            {label}
        </span>
    );

    if (url) {
        return (
            <a href={url} target="_blank" rel="noreferrer" className="no-underline hover:opacity-80 transition-opacity">
                {dot}
            </a>
        );
    }

    return dot;
}

export function YandexBadge({ variant }: { variant: NormalizedReleaseVariant }) {
    if (variant.isAvailable === false) {
        return (
            <ProviderDot
                color="bg-danger/10 text-danger border-danger/20"
                label="YA ✕"
            />
        );
    }

    return (
        <ProviderDot
            color="bg-yandex/10 text-yandex border-yandex/20"
            label="Yandex"
            url={variant.url}
        />
    );
}

export function SourceBadges({ variants }: { variants: NormalizedReleaseVariant[] }) {
    const hasSpotify = variants.find((v) => v.sourceProvider === "spotify");
    const hasApple = variants.find((v) => v.sourceProvider === "apple_music");
    const hasYandex = variants.find((v) => v.sourceProvider === "yandex");
    const hasYoutube = variants.find((v) => v.sourceProvider === "youtube");

    return (
        <div className="flex flex-wrap gap-1">
            {hasSpotify && (
                <ProviderDot
                    color="bg-spotify/10 text-spotify border-spotify/20"
                    label="Spotify"
                    url={hasSpotify.url}
                />
            )}
            {hasApple && (
                <ProviderDot
                    color="bg-apple/10 text-apple border-apple/20"
                    label="Apple"
                    url={hasApple.url}
                />
            )}
            {hasYoutube && (
                <ProviderDot
                    color="bg-youtube/10 text-youtube border-youtube/20"
                    label="YouTube"
                    url={hasYoutube.url}
                />
            )}
            {hasYandex && <YandexBadge variant={hasYandex} />}
        </div>
    );
}
