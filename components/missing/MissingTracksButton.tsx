"use client";

import { useState } from "react";

type MissingTrack = {
    title: string;
    position?: number | null;
};

type MissingTracksApiResponse = {
    missingTracks: MissingTrack[];
    stats: {
        homeCount: number;
        compareCount: number;
        matchedCount: number;
        missingCount: number;
    };
};

export function MissingTracksButton({ releaseId }: { releaseId: string }) {
    const [expanded, setExpanded] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [data, setData] = useState<MissingTracksApiResponse | null>(null);

    const handleToggle = async () => {
        const nextExpanded = !expanded;
        setExpanded(nextExpanded);
        if (!nextExpanded || data || loading) return;

        setLoading(true);
        setError(null);

        try {
            const response = await fetch(`/api/releases/${releaseId}/missing-tracks?homeMarket=RU`, {
                method: "GET",
                cache: "no-store",
            });
            if (!response.ok) {
                setError("failed to load");
                return;
            }

            const payload = await response.json() as MissingTracksApiResponse;
            setData(payload);
        } catch {
            setError("failed to load");
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="mt-1.5">
            <button
                type="button"
                onClick={() => void handleToggle()}
                className="inline-flex items-center gap-2 rounded-md border border-border-muted px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-text-secondary hover:text-text-primary hover:bg-bg-surface transition-colors"
            >
                Missing tracks
            </button>

            {expanded && (
                <div className="mt-2 rounded-md border border-border-subtle bg-bg-surface/40 p-2 text-xs text-text-secondary">
                    <div className="mb-1.5 inline-flex rounded-full border border-cyan-400/40 px-2 py-0.5 text-[10px] uppercase tracking-wide text-cyan-300">
                        source: MusicBrainz
                    </div>

                    {loading && <p>loading...</p>}
                    {error && <p className="text-red-300">{error}</p>}

                    {!loading && !error && data && data.missingTracks.length === 0 && (
                        <p>
                            no missing tracks (matched {data.stats.matchedCount} / {data.stats.compareCount})
                        </p>
                    )}

                    {!loading && !error && data && data.missingTracks.length > 0 && (
                        <ul className="space-y-1">
                            {data.missingTracks.map((track, index) => (
                                <li key={`${track.title}-${index}`} className="text-text-primary">
                                    {typeof track.position === "number" ? `${track.position}. ` : ""}
                                    {track.title}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </div>
    );
}
