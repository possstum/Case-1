"use client";

import { useState, useEffect, useRef } from "react";

interface Playlist {
    id: string;
    name: string;
}

interface PlaylistMenuProps {
    releaseItemId: string;
}

export default function PlaylistMenu({ releaseItemId }: PlaylistMenuProps) {
    const [playlists, setPlaylists] = useState<Playlist[]>([]);
    const [isOpen, setIsOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    const [newPlaylistName, setNewPlaylistName] = useState("");
    const menuRef = useRef<HTMLDivElement>(null);

    // Click outside to close
    useEffect(() => {
        if (!isOpen) return;
        const handler = (e: MouseEvent) => {
            if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        document.addEventListener("mousedown", handler);
        return () => document.removeEventListener("mousedown", handler);
    }, [isOpen]);

    useEffect(() => {
        if (isOpen) {
            fetchPlaylists();
        }
    }, [isOpen]);

    const fetchPlaylists = async () => {
        try {
            const res = await fetch("/api/playlists");
            const data = await res.json();
            if (data.success) {
                setPlaylists(data.results);
            }
        } catch {
            console.error("Failed to fetch playlists");
        }
    };

    const addToPlaylist = async (playlistId: string) => {
        setLoading(true);
        try {
            await fetch(`/api/playlists/${playlistId}/tracks`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ releaseItemId }),
            });
            setIsOpen(false);
        } catch {
            console.error("Failed to add track to playlist");
        } finally {
            setLoading(false);
        }
    };

    const createPlaylist = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!newPlaylistName.trim()) return;

        setLoading(true);
        try {
            const res = await fetch("/api/playlists", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: newPlaylistName }),
            });
            const data = await res.json();
            if (data.success) {
                setPlaylists([data.playlist, ...playlists]);
                setNewPlaylistName("");
                await addToPlaylist(data.playlist.id);
            }
        } catch {
            console.error("Failed to create playlist");
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="relative" ref={menuRef}>
            <button
                onClick={() => setIsOpen(!isOpen)}
                className="p-1.5 text-text-tertiary hover:text-text-primary rounded-full transition-colors hover:bg-white/5"
                aria-label="Add to playlist"
            >
                <svg className="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="1" />
                    <circle cx="19" cy="12" r="1" />
                    <circle cx="5" cy="12" r="1" />
                </svg>
            </button>

            {isOpen && (
                <div className="absolute right-0 mt-2 w-60 glass-strong rounded-xl shadow-lg p-3 z-50 animate-fade-in-scale">
                    <h3 className="text-xs font-semibold text-text-secondary uppercase tracking-wider mb-2 px-1">
                        Add to Playlist
                    </h3>

                    <div className="max-h-40 overflow-y-auto mb-2 space-y-0.5">
                        {playlists.map((p) => (
                            <button
                                key={p.id}
                                onClick={() => addToPlaylist(p.id)}
                                disabled={loading}
                                className="w-full text-left px-2.5 py-2 text-sm text-text-secondary
                                    hover:bg-bg-surface hover:text-text-primary rounded-lg transition-colors truncate"
                            >
                                {p.name}
                            </button>
                        ))}
                        {playlists.length === 0 && (
                            <p className="text-xs text-text-tertiary px-2.5 py-2">No playlists yet</p>
                        )}
                    </div>

                    <div className="border-t border-border-muted pt-2">
                        <form onSubmit={createPlaylist} className="flex flex-col gap-1.5">
                            <input
                                type="text"
                                className="w-full bg-bg-surface text-sm text-text-primary px-2.5 py-1.5
                                    rounded-lg border border-border-default outline-none
                                    focus:border-accent transition-colors placeholder:text-text-placeholder"
                                placeholder="New playlist name..."
                                value={newPlaylistName}
                                onChange={(e) => setNewPlaylistName(e.target.value)}
                                disabled={loading}
                            />
                            <button
                                type="submit"
                                disabled={loading || !newPlaylistName.trim()}
                                className="gradient-accent hover:opacity-90 disabled:opacity-40
                                    text-white text-xs font-semibold py-1.5 rounded-lg transition-opacity"
                            >
                                Create & Add
                            </button>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}
