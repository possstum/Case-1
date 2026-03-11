"use client";

import { NormalizedReleaseVariant } from "@/types/integration";
import { SourceBadges } from "./SourceBadges";
import LikeButton from "./LikeButton";
import PlaylistMenu from "./PlaylistMenu";
import { usePlayerStore } from "@/store/usePlayerStore";

export interface UnifiedReleaseItem {
    id: string;
    canonicalTitle: string;
    canonicalArtist: string;
    coverUrl?: string | null;
    variants: NormalizedReleaseVariant[];
}

export function ReleaseCard({ item, showActions = true }: { item: UnifiedReleaseItem; showActions?: boolean }) {
    const { playItem } = usePlayerStore();

    const playableVariant = item.variants.find((v) => Boolean(v.previewUrl || v.streamUrl || v.url));

    return (
        <div className="group relative rounded-xl overflow-hidden bg-bg-elevated/60 border border-border-subtle
            hover:bg-bg-surface hover:border-border-default
            transition-all duration-300 ease-[var(--ease-out)]
            hover:shadow-lg flex flex-col">

            {/* Cover */}
            <div className="relative aspect-square w-full bg-bg-surface overflow-hidden">
                {item.coverUrl ? (
                    <img
                        src={item.coverUrl}
                        alt={item.canonicalTitle}
                        className="w-full h-full object-cover transition-transform duration-500 ease-[var(--ease-out)]
                            group-hover:scale-[1.04]"
                        loading="lazy"
                    />
                ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center
                        bg-gradient-to-br from-bg-surface to-bg-overlay">
                        <svg className="w-10 h-10 text-text-tertiary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                            <path d="M9 18V5l12-2v13" />
                            <circle cx="6" cy="18" r="3" />
                            <circle cx="18" cy="16" r="3" />
                        </svg>
                    </div>
                )}

                {/* Play overlay */}
                {playableVariant && (
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-all duration-300 flex items-end justify-end p-3">
                        <button
                            onClick={() => void playItem(item)}
                            className="w-11 h-11 rounded-full gradient-accent text-white shadow-lg
                                opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0
                                transition-all duration-300 ease-[var(--ease-out)]
                                hover:scale-105 hover:shadow-[var(--shadow-glow)]
                                flex items-center justify-center"
                            aria-label="Play Track"
                        >
                            <svg className="w-5 h-5 ml-0.5" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M8 5v14l11-7z" />
                            </svg>
                        </button>
                    </div>
                )}
            </div>

            {/* Info */}
            <div className="p-3.5 flex flex-col flex-1 gap-1">
                <div className="flex justify-between items-start gap-2">
                    <div className="flex-1 min-w-0">
                        <h3 className="text-text-primary font-semibold text-sm truncate leading-snug" title={item.canonicalTitle}>
                            {item.canonicalTitle}
                        </h3>
                        <p className="text-text-secondary text-xs truncate mt-0.5" title={item.canonicalArtist}>
                            {item.canonicalArtist}
                        </p>
                    </div>

                    {showActions && (
                        <div className="flex items-center gap-0 -mt-0.5 -mr-1.5 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
                            <LikeButton releaseItemId={item.id} />
                            <PlaylistMenu releaseItemId={item.id} />
                        </div>
                    )}
                </div>

                <div className="mt-auto pt-2">
                    <SourceBadges variants={item.variants} />
                </div>
            </div>
        </div>
    );
}
