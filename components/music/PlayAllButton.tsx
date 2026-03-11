"use client";

import { UnifiedReleaseItem } from "./ReleaseCard";
import { usePlayerStore } from "@/store/usePlayerStore";

export function PlayAllButton({ items }: { items: UnifiedReleaseItem[] }) {
    const { playQueue } = usePlayerStore();

    if (!items || items.length === 0) return null;

    return (
        <button
            onClick={() => void playQueue(items, 0)}
            className="inline-flex items-center gap-2 gradient-accent text-white
                px-5 py-2.5 rounded-full font-semibold text-sm
                transition-all duration-200 ease-[var(--ease-out)]
                shadow-md hover:shadow-[var(--shadow-glow)] hover:scale-[1.03]
                active:scale-[0.98]"
        >
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
                <path d="M8 5v14l11-7z" />
            </svg>
            Play All
        </button>
    );
}
