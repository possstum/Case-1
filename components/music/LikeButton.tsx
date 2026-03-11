"use client";

import { useState } from "react";

interface LikeButtonProps {
    releaseItemId: string;
    initialLiked?: boolean;
}

export default function LikeButton({ releaseItemId, initialLiked = false }: LikeButtonProps) {
    const [liked, setLiked] = useState(initialLiked);
    const [loading, setLoading] = useState(false);
    const [animate, setAnimate] = useState(false);

    const toggleLike = async () => {
        setLoading(true);
        try {
            if (liked) {
                await fetch("/api/likes", {
                    method: "DELETE",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ releaseItemId }),
                });
                setLiked(false);
            } else {
                await fetch("/api/likes", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ releaseItemId }),
                });
                setLiked(true);
                setAnimate(true);
                setTimeout(() => setAnimate(false), 400);
            }
        } catch (error) {
            console.error("Failed to toggle like", error);
        } finally {
            setLoading(false);
        }
    };

    return (
        <button
            onClick={toggleLike}
            disabled={loading}
            className={`p-1.5 rounded-full transition-all duration-200
                ${liked
                    ? "text-danger hover:text-danger/80"
                    : "text-text-tertiary hover:text-text-primary"
                }
                ${animate ? "animate-pulse-like" : ""}
                hover:bg-white/5 disabled:opacity-40`}
            aria-label={liked ? "Unlike" : "Like"}
        >
            <svg
                className="w-[18px] h-[18px]"
                viewBox="0 0 24 24"
                fill={liked ? "currentColor" : "none"}
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
            >
                <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
            </svg>
        </button>
    );
}
