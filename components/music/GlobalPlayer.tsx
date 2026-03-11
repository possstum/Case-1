"use client";

import { usePlayerStore } from "@/store/usePlayerStore";
import { useEffect, useRef, useState, useCallback } from "react";

export function GlobalPlayer() {
    const {
        queue,
        currentIndex,
        isPlaying,
        activeVariant,
        activeStream,
        activeEmbedUrl,
        pendingResolve,
        lastResolveError,
        next,
        prev,
        setPlaying,
        reResolveActiveStream,
        clearQueue,
    } = usePlayerStore();

    const audioRef = useRef<HTMLAudioElement | null>(null);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [volume, setVolume] = useState(0.8);
    const [isSeeking, setIsSeeking] = useState(false);

    // Sync audio source
    useEffect(() => {
        if (!audioRef.current || !activeStream) return;
        const element = audioRef.current;

        if (element.src !== activeStream.streamUrl) {
            element.src = activeStream.streamUrl;
        }

        if (isPlaying) {
            element.play().catch((error) => console.error("Audio play failed", error));
        } else {
            element.pause();
        }
    }, [activeStream, isPlaying]);

    // Volume sync
    useEffect(() => {
        if (audioRef.current) {
            audioRef.current.volume = volume;
        }
    }, [volume]);

    // Stream refresh timer
    useEffect(() => {
        if (!activeStream?.expiresAt) return;

        const expiresAtMs = new Date(activeStream.expiresAt).getTime();
        const now = Date.now();
        const refreshIn = Math.max(0, expiresAtMs - now - 15_000);

        const timer = setTimeout(() => {
            reResolveActiveStream().catch((error) => console.error("Stream refresh failed", error));
        }, refreshIn);

        return () => clearTimeout(timer);
    }, [activeStream?.expiresAt, reResolveActiveStream]);

    // Time update
    const handleTimeUpdate = useCallback(() => {
        if (audioRef.current && !isSeeking) {
            setCurrentTime(audioRef.current.currentTime);
        }
    }, [isSeeking]);

    const handleLoadedMetadata = useCallback(() => {
        if (audioRef.current) {
            setDuration(audioRef.current.duration);
        }
    }, []);

    // Seek
    const handleSeek = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
        const time = parseFloat(e.target.value);
        setCurrentTime(time);
        if (audioRef.current) {
            audioRef.current.currentTime = time;
        }
    }, []);

    // Toggle play/pause
    const togglePlay = useCallback(() => {
        if (!audioRef.current) return;
        if (isPlaying) {
            audioRef.current.pause();
        } else {
            audioRef.current.play().catch(console.error);
        }
    }, [isPlaying]);

    const formatTime = (seconds: number) => {
        if (!isFinite(seconds) || isNaN(seconds)) return "0:00";
        const m = Math.floor(seconds / 60);
        const s = Math.floor(seconds % 60);
        return `${m}:${s.toString().padStart(2, "0")}`;
    };

    const withAutoplay = (url: string) => {
        if (url.includes("autoplay=")) {
            return url.replace(/autoplay=0/g, "autoplay=1");
        }
        return url.includes("?") ? `${url}&autoplay=1` : `${url}?autoplay=1`;
    };

    if (!activeVariant || currentIndex === -1) return null;

    const currentItem = queue[currentIndex];
    const progressPercent = duration > 0 ? (currentTime / duration) * 100 : 0;
    const embedFallbackUrl = activeEmbedUrl ? withAutoplay(activeEmbedUrl) : null;

    if (!activeStream && embedFallbackUrl) {
        return (
            <div
                className="fixed bottom-0 left-0 right-0 z-50 glass-strong border-t border-border-muted"
                style={{ height: "var(--player-height)" }}
            >
                <div className="absolute bottom-full right-3 md:right-4 mb-2 w-[min(92vw,420px)] aspect-video
                    rounded-lg overflow-hidden border border-border-muted shadow-xl bg-bg-surface">
                    <iframe
                        src={embedFallbackUrl}
                        title={`${currentItem?.canonicalTitle ?? "Track"} embed`}
                        className="w-full h-full"
                        allow="autoplay; encrypted-media; picture-in-picture"
                        allowFullScreen
                    />
                </div>

                <div className="h-full px-3 md:px-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                        <p className="text-text-primary font-medium text-sm truncate">
                            {currentItem?.canonicalTitle}
                        </p>
                        <p className="text-text-secondary text-xs truncate">
                            {currentItem?.canonicalArtist}
                        </p>
                    </div>

                    <div className="flex items-center gap-2">
                        <button
                            onClick={() => void prev()}
                            disabled={currentIndex <= 0}
                            className="px-3 py-1.5 rounded-md text-xs text-text-secondary border border-border-muted
                                hover:text-text-primary disabled:opacity-30 transition-colors"
                        >
                            Prev
                        </button>
                        <button
                            onClick={() => void next()}
                            disabled={currentIndex >= queue.length - 1}
                            className="px-3 py-1.5 rounded-md text-xs text-text-secondary border border-border-muted
                                hover:text-text-primary disabled:opacity-30 transition-colors"
                        >
                            Next
                        </button>
                        <a
                            href={embedFallbackUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="px-3 py-1.5 rounded-md text-xs text-accent border border-accent/40 hover:bg-accent/10 transition-colors"
                        >
                            Open
                        </a>
                        <button
                            onClick={clearQueue}
                            className="px-3 py-1.5 rounded-md text-xs text-danger border border-danger/40 hover:bg-danger/10 transition-colors"
                        >
                            Close
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="fixed bottom-0 left-0 right-0 z-50 glass-strong border-t border-border-muted"
            style={{ height: "var(--player-height)" }}>

            {/* Progress bar (thin line at top) */}
            <div className="absolute top-0 left-0 right-0 h-1 bg-border-muted group cursor-pointer">
                <div
                    className="h-full bg-accent transition-[width] duration-100"
                    style={{ width: `${progressPercent}%` }}
                />
                <input
                    type="range"
                    min={0}
                    max={duration || 0}
                    step={0.1}
                    value={currentTime}
                    onChange={handleSeek}
                    onMouseDown={() => setIsSeeking(true)}
                    onMouseUp={() => setIsSeeking(false)}
                    className="absolute top-0 left-0 w-full h-1 opacity-0 cursor-pointer"
                />
            </div>

            <div className="flex items-center h-full px-3 md:px-4 gap-3 md:gap-4">
                {/* Left: Track info */}
                <div className="flex items-center gap-3 w-1/4 min-w-0 md:w-1/3">
                    {currentItem?.coverUrl && (
                        <img
                            src={currentItem.coverUrl}
                            className="w-12 h-12 rounded-md object-cover flex-shrink-0 shadow-md"
                            alt="Cover"
                        />
                    )}
                    <div className="min-w-0 hidden sm:block">
                        <p className="text-text-primary font-medium text-sm truncate">
                            {currentItem?.canonicalTitle}
                        </p>
                        <p className="text-text-secondary text-xs truncate">
                            {currentItem?.canonicalArtist}
                        </p>
                    </div>
                </div>

                {/* Center: Controls */}
                <div className="flex-1 flex flex-col items-center justify-center max-w-xl gap-0.5">
                    <div className="flex items-center gap-5">
                        {/* Prev */}
                        <button
                            onClick={() => void prev()}
                            disabled={currentIndex <= 0}
                            className="text-text-secondary hover:text-text-primary disabled:opacity-30 transition-colors"
                        >
                            <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                            </svg>
                        </button>

                        {/* Play/Pause */}
                        <button
                            onClick={togglePlay}
                            disabled={pendingResolve}
                            className="w-9 h-9 rounded-full bg-text-primary text-bg-base flex items-center justify-center
                                hover:scale-105 transition-transform disabled:opacity-50"
                        >
                            {pendingResolve ? (
                                <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                    <path d="M21 12a9 9 0 11-6.219-8.56" />
                                </svg>
                            ) : isPlaying ? (
                                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
                                    <path d="M6 4h4v16H6zM14 4h4v16h-4z" />
                                </svg>
                            ) : (
                                <svg className="w-5 h-5 ml-0.5" viewBox="0 0 24 24" fill="currentColor">
                                    <path d="M8 5v14l11-7z" />
                                </svg>
                            )}
                        </button>

                        {/* Next */}
                        <button
                            onClick={() => void next()}
                            disabled={currentIndex >= queue.length - 1}
                            className="text-text-secondary hover:text-text-primary disabled:opacity-30 transition-colors"
                        >
                            <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" />
                            </svg>
                        </button>
                    </div>

                    {/* Time display */}
                    <div className="hidden md:flex items-center gap-2 text-[10px] text-text-tertiary">
                        <span>{formatTime(currentTime)}</span>
                        <span>/</span>
                        <span>{formatTime(duration)}</span>
                    </div>

                    {lastResolveError && !pendingResolve && (
                        <p className="text-[10px] text-danger truncate max-w-48">{lastResolveError}</p>
                    )}
                </div>

                {/* Right: Volume + source */}
                <div className="w-1/4 md:w-1/3 flex items-center justify-end gap-3">
                    {/* Source badge */}
                    <span className="hidden lg:inline-block text-[10px] text-text-tertiary uppercase tracking-wider
                        px-2 py-0.5 rounded-full bg-bg-surface border border-border-muted">
                        {activeStream?.provider ?? activeVariant.sourceProvider}
                    </span>

                    {/* Volume */}
                    <div className="hidden md:flex items-center gap-2 group">
                        <svg className="w-4 h-4 text-text-secondary" viewBox="0 0 24 24" fill="currentColor">
                            {volume === 0 ? (
                                <path d="M16.5 12A4.5 4.5 0 0014 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0021 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 003.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z" />
                            ) : volume < 0.5 ? (
                                <path d="M18.5 12A4.5 4.5 0 0016 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM5 9v6h4l5 5V4L9 9H5z" />
                            ) : (
                                <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0014 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
                            )}
                        </svg>
                        <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.01}
                            value={volume}
                            onChange={(e) => setVolume(parseFloat(e.target.value))}
                            className="w-20 h-1"
                        />
                    </div>

                    {/* Queue count */}
                    <span className="text-[10px] text-text-tertiary tabular-nums">
                        {currentIndex + 1}/{queue.length}
                    </span>
                </div>
            </div>

            {/* Hidden audio element */}
            <audio
                ref={audioRef}
                onTimeUpdate={handleTimeUpdate}
                onLoadedMetadata={handleLoadedMetadata}
                onEnded={() => void next()}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                preload="metadata"
            />
        </div>
    );
}
