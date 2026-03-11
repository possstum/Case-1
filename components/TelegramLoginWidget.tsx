"use client";

import { useEffect, useRef } from "react";
import { signIn } from "next-auth/react";

interface TelegramLoginWidgetProps {
    botName: string;
    buttonSize?: "large" | "medium" | "small";
    cornerRadius?: number;
    requestAccess?: boolean;
    usePic?: boolean;
}

declare global {
    interface Window {
        onTelegramAuth?: (user: Record<string, unknown>) => Promise<void>;
    }
}

export default function TelegramLoginWidget({
    botName,
    buttonSize = "large",
    cornerRadius = 8,
    requestAccess = true,
    usePic = true,
}: TelegramLoginWidgetProps) {
    const containerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!containerRef.current) return;

        // Prevent adding multiple scripts if re-rendering
        if (containerRef.current.children.length > 0) return;

        window.onTelegramAuth = async (user: Record<string, unknown>) => {
            // 1. Call our API route to validate the hash
            const res = await fetch("/api/auth/telegram", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                },
                body: JSON.stringify(user),
            });

            if (!res.ok) {
                console.error("Telegram validation failed");
                return;
            }

            const data = await res.json();

            // 2. If valid, trigger NextAuth signin
            // We pass a special flag to our CredentialsProvider
            if (data.success && data.user) {
                await signIn("credentials", {
                    redirect: true,
                    callbackUrl: "/for-you",
                    isTelegram: "true",
                    telegramEmail: data.user.email,
                });
            }
        };

        const script = document.createElement("script");
        script.src = "https://telegram.org/js/telegram-widget.js?22";
        script.setAttribute("data-telegram-login", botName);
        script.setAttribute("data-size", buttonSize);
        script.setAttribute("data-radius", cornerRadius.toString());
        script.setAttribute("data-request-access", requestAccess ? "write" : "read");
        script.setAttribute("data-userpic", usePic.toString());
        script.setAttribute("data-onauth", "onTelegramAuth(user)");
        script.async = true;

        containerRef.current.appendChild(script);
    }, [botName, buttonSize, cornerRadius, requestAccess, usePic]);

    return <div ref={containerRef} className="flex justify-center my-4" />;
}
