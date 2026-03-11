"use client";

import { useLocale } from "next-intl";
import { useRouter, usePathname } from "next/navigation";
import { useTransition } from "react";

export default function LanguageSwitcher() {
    const locale = useLocale();
    const router = useRouter();
    const pathname = usePathname();
    const [isPending, startTransition] = useTransition();

    const switchLocale = (newLocale: string) => {
        // Replace locale prefix in pathname
        const newPath = pathname.replace(/^\/(en|ru)/, `/${newLocale}`);

        // Persist preference
        fetch("/api/user/language", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ locale: newLocale }),
        }).catch(console.error);

        startTransition(() => {
            router.replace(newPath);
        });
    };

    return (
        <div className="flex items-center gap-0.5 bg-bg-surface rounded-full p-0.5 border border-border-muted">
            <button
                onClick={() => switchLocale("en")}
                disabled={isPending}
                className={`px-2.5 py-1 rounded-full text-xs font-medium transition-all duration-200
                    ${locale === "en"
                        ? "bg-bg-overlay text-text-primary shadow-sm"
                        : "text-text-tertiary hover:text-text-secondary"
                    }`}
            >
                EN
            </button>
            <button
                onClick={() => switchLocale("ru")}
                disabled={isPending}
                className={`px-2.5 py-1 rounded-full text-xs font-medium transition-all duration-200
                    ${locale === "ru"
                        ? "bg-bg-overlay text-text-primary shadow-sm"
                        : "text-text-tertiary hover:text-text-secondary"
                    }`}
            >
                RU
            </button>
        </div>
    );
}
