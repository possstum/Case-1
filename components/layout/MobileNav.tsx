"use client";

import { usePathname } from "next/navigation";
import { Link } from "@/i18n/routing";

const MOBILE_NAV_ITEMS = [
    { href: "/", icon: "home", label: "Home" },
    { href: "/search", icon: "search", label: "Search" },
    { href: "/hot", icon: "hot", label: "Hot" },
    { href: "/for-you", icon: "heart", label: "For You" },
] as const;

function MobileIcon({ icon, active }: { icon: string; active: boolean }) {
    const cls = `w-5 h-5 ${active ? "text-accent" : "text-text-tertiary"}`;
    switch (icon) {
        case "home":
            return (
                <svg className={cls} viewBox="0 0 24 24" fill={active ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
                    <path d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-4 0h4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
            );
        case "search":
            return (
                <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                </svg>
            );
        case "hot":
            return (
                <svg className={cls} viewBox="0 0 24 24" fill={active ? "currentColor" : "none"} stroke={active ? "none" : "currentColor"} strokeWidth="2">
                    <path d="M12 23a7.5 7.5 0 01-5.138-12.963C8.204 8.774 11.5 6.5 11 1.5c6 4 9 8 3 14 1 0 2.5 0 5-2.47.27.68.5 1.43.5 2.47 0 4.14-3.36 7.5-7.5 7.5z" />
                </svg>
            );
        case "heart":
            return (
                <svg className={cls} viewBox="0 0 24 24" fill={active ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0016.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 002 8.5c0 2.3 1.5 4.05 3 5.5l7 7z" />
                </svg>
            );
        default:
            return null;
    }
}

export function MobileNav() {
    const pathname = usePathname();
    const pathWithoutLocale = pathname.replace(/^\/(en|ru)/, "") || "/";

    const isActive = (href: string) => {
        if (href === "/") return pathWithoutLocale === "/" || pathWithoutLocale === "";
        return pathWithoutLocale.startsWith(href);
    };

    return (
        <nav
            className="fixed bottom-[var(--player-height)] left-0 right-0 z-40 md:hidden
                glass-strong border-t border-border-muted"
            style={{ height: "var(--mobile-nav-height)" }}
        >
            <div className="flex items-center justify-around h-full px-2">
                {MOBILE_NAV_ITEMS.map((item) => {
                    const active = isActive(item.href);
                    return (
                        <Link
                            key={item.href}
                            href={item.href}
                            className={`flex flex-col items-center justify-center gap-0.5 py-1 px-3 rounded-lg transition-colors
                                ${active ? "text-accent" : "text-text-tertiary"}`}
                        >
                            <MobileIcon icon={item.icon} active={active} />
                            <span className="text-[10px] font-medium">{item.label}</span>
                        </Link>
                    );
                })}
            </div>
        </nav>
    );
}
