import { create } from "zustand";
import { persist } from "zustand/middleware";
import { UnifiedReleaseItem } from "@/components/music/ReleaseCard";
import { NormalizedReleaseVariant } from "@/types/integration";
import { ResolvedStream } from "@/lib/contracts/domain";

interface PlayerState {
    queue: UnifiedReleaseItem[];
    currentIndex: number;
    isPlaying: boolean;
    activeVariant: NormalizedReleaseVariant | null;
    activeStream: ResolvedStream | null;
    activeEmbedUrl: string | null;
    pendingResolve: boolean;
    lastResolveError?: string;

    playItem: (item: UnifiedReleaseItem) => Promise<void>;
    playQueue: (items: UnifiedReleaseItem[], startIndex?: number) => Promise<void>;
    addToQueue: (item: UnifiedReleaseItem) => void;
    removeFromQueue: (index: number) => void;
    clearQueue: () => void;

    next: () => Promise<void>;
    prev: () => Promise<void>;

    setPlaying: (playing: boolean) => void;
    reResolveActiveStream: () => Promise<void>;
}

async function resolveStreamForRelease(releaseItemId: string): Promise<ResolvedStream> {
    const response = await fetch("/api/stream/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            releaseItemId,
            preferredProviders: ["youtube", "vk", "telegram", "soundcloud"],
            clientCapabilities: {
                supportsHls: true,
                supportsWebm: true,
            },
        }),
    });

    if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload?.errorCode ?? `STREAM_RESOLVE_HTTP_${response.status}`);
    }

    const payload = await response.json();
    return {
        streamUrl: payload.streamUrl,
        streamType: payload.streamType,
        expiresAt: payload.expiresAt,
        durationMs: payload.durationMs,
        provider: payload.provider,
        headers: payload.headers,
    } as ResolvedStream;
}

function pickPreferredVariant(item: UnifiedReleaseItem): NormalizedReleaseVariant | null {
    return item.variants.find((v) => Boolean(v.previewUrl))
        || item.variants.find((v) => v.sourceProvider === "youtube" && Boolean(v.embedUrl))
        || item.variants.find((v) => Boolean(v.embedUrl))
        || item.variants.find((v) => Boolean(v.url))
        || item.variants[0]
        || null;
}

export const usePlayerStore = create<PlayerState>()(
    persist(
        (set, get) => ({
            queue: [],
            currentIndex: -1,
            isPlaying: false,
            activeVariant: null,
            activeStream: null,
            activeEmbedUrl: null,
            pendingResolve: false,
            lastResolveError: undefined,

            playItem: async (item) => {
                set({
                    queue: [item],
                    currentIndex: 0,
                    activeVariant: pickPreferredVariant(item),
                    activeStream: null,
                    activeEmbedUrl: null,
                    pendingResolve: true,
                    isPlaying: false,
                    lastResolveError: undefined,
                });

                await get().reResolveActiveStream();
                recordPlayHistory(item.id);
            },

            playQueue: async (items, startIndex = 0) => {
                const item = items[startIndex];
                if (!item) return;

                set({
                    queue: items,
                    currentIndex: startIndex,
                    activeVariant: pickPreferredVariant(item),
                    activeStream: null,
                    activeEmbedUrl: null,
                    pendingResolve: true,
                    isPlaying: false,
                    lastResolveError: undefined,
                });

                await get().reResolveActiveStream();
                recordPlayHistory(item.id);
            },

            addToQueue: (item) => {
                set((state) => ({ queue: [...state.queue, item] }));
            },

            removeFromQueue: (index) => {
                set((state) => {
                    const newQueue = [...state.queue];
                    newQueue.splice(index, 1);
                    return { queue: newQueue };
                });
            },

            clearQueue: () => {
                set({
                    queue: [],
                    currentIndex: -1,
                    activeVariant: null,
                    activeStream: null,
                    activeEmbedUrl: null,
                    pendingResolve: false,
                    isPlaying: false,
                    lastResolveError: undefined,
                });
            },

            next: async () => {
                const { queue, currentIndex } = get();
                if (currentIndex < queue.length - 1) {
                    const nextIndex = currentIndex + 1;
                    const item = queue[nextIndex];

                    set({
                        currentIndex: nextIndex,
                        activeVariant: pickPreferredVariant(item),
                        activeStream: null,
                        activeEmbedUrl: null,
                        pendingResolve: true,
                        isPlaying: false,
                        lastResolveError: undefined,
                    });

                    await get().reResolveActiveStream();
                    recordPlayHistory(item.id);
                } else {
                    set({ isPlaying: false });
                }
            },

            prev: async () => {
                const { queue, currentIndex } = get();
                if (currentIndex > 0) {
                    const prevIndex = currentIndex - 1;
                    const item = queue[prevIndex];

                    set({
                        currentIndex: prevIndex,
                        activeVariant: pickPreferredVariant(item),
                        activeStream: null,
                        activeEmbedUrl: null,
                        pendingResolve: true,
                        isPlaying: false,
                        lastResolveError: undefined,
                    });

                    await get().reResolveActiveStream();
                    recordPlayHistory(item.id);
                }
            },

            setPlaying: (playing) => set({ isPlaying: playing }),

            reResolveActiveStream: async () => {
                const { queue, currentIndex } = get();
                const item = queue[currentIndex];
                if (!item) return;

                set({ pendingResolve: true, lastResolveError: undefined });

                try {
                    const stream = await resolveStreamForRelease(item.id);
                    set({
                        activeStream: stream,
                        activeEmbedUrl: null,
                        pendingResolve: false,
                        isPlaying: true,
                    });
                } catch (error) {
                    const fallbackVariant = pickPreferredVariant(item);
                    const fallbackEmbedUrl = fallbackVariant?.embedUrl ?? null;

                    set({
                        activeStream: null,
                        activeEmbedUrl: fallbackEmbedUrl,
                        pendingResolve: false,
                        isPlaying: Boolean(fallbackEmbedUrl),
                        lastResolveError: fallbackEmbedUrl
                            ? undefined
                            : (error instanceof Error ? error.message : "RESOLVE_FAILED"),
                    });
                }
            },
        }),
        {
            name: "antigravity-player-queue",
            partialize: (state) => ({
                queue: state.queue,
                currentIndex: state.currentIndex,
            }),
        }
    )
);

function recordPlayHistory(releaseItemId: string) {
    fetch("/api/playhistory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ releaseItemId }),
    }).catch((error) => console.error("Playback log failed:", error));
}
