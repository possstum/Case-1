"use client";

import { usePathname } from "next/navigation";
import { Link } from "@/i18n/routing";
import { useTranslations } from "next-intl";

interface SidebarProps {
    collapsed: boolean;
    onToggle: () => void;
}

const NAV_ITEMS = [
    { href: "/", icon: "home", labelKey: "home" },
    { href: "/search", icon: "search", labelKey: "search" },
    { href: "/hot", icon: "hot", labelKey: "hot" },
    { href: "/new", icon: "new", labelKey: "new_releases" },
    { href: "/charts", icon: "charts", labelKey: "charts" },
    { href: "/for-you", icon: "for-you", labelKey: "for_you" },
    { href: "/missing", icon: "missing", labelKey: "missing" },
] as const;

function NavIcon({ icon, className = "w-5 h-5" }: { icon: string; className?: string }) {
    switch (icon) {
        case "home":
            return (
                <svg className={className} viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12.71 2.29a1 1 0 00-1.42 0l-9 9a1 1 0 000 1.42A1 1 0 003 13h1v7a2 2 0 002 2h12a2 2 0 002-2v-7h1a1 1 0 00.71-1.71zM9 20v-5a1 1 0 011-1h4a1 1 0 011 1v5H9zm10 0h-3v-5a3 3 0 00-3-3h-2a3 3 0 00-3 3v5H6v-7.59l6-6 6 6z" />
                </svg>
            );
        case "search":
            return (
                <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                </svg>
            );
        case "hot":
            return (
                <svg className={className} viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 23a7.5 7.5 0 01-5.138-12.963C8.204 8.774 11.5 6.5 11 1.5c6 4 9 8 3 14 1 0 2.5 0 5-2.47.27.68.5 1.43.5 2.47 0 4.14-3.36 7.5-7.5 7.5z" />
                </svg>
            );
        case "new":
            return (
                <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                </svg>
            );
        case "charts":
            return (
                <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M18 20V10" />
                    <path d="M12 20V4" />
                    <path d="M6 20v-6" />
                </svg>
            );
        case "for-you":
            return (
                <svg className={className} viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
                </svg>
            );
        case "missing":
            return (
                <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10" />
                    <path d="m15 9-6 6" />
                    <path d="m9 9 6 6" />
                </svg>
            );
        default:
            return null;
    }
}

export function Sidebar({ collapsed, onToggle }: SidebarProps) {
    const pathname = usePathname();
    const t = useTranslations("Navigation");

    // Strip locale prefix for matching
    const pathWithoutLocale = pathname.replace(/^\/(en|ru)/, "") || "/";

    const isActive = (href: string) => {
        if (href === "/") return pathWithoutLocale === "/" || pathWithoutLocale === "";
        return pathWithoutLocale.startsWith(href);
    };

    return (
        <aside
            className={`fixed top-0 left-0 h-full z-40 flex flex-col transition-all duration-300 ease-[var(--ease-out)]
                bg-bg-inset border-r border-border-muted
                ${collapsed ? "w-[var(--sidebar-collapsed)]" : "w-[var(--sidebar-width)]"}
                max-md:hidden`}
        >
            {/* Logo + Collapse */}
            <div className="flex items-center justify-between h-[var(--header-height)] px-4 flex-shrink-0">
                {!collapsed && (
                    <Link href="/" className="flex items-center gap-2 group">
                        <div className="w-8 h-8 rounded-lg gradient-accent flex items-center justify-center shadow-md">
                            <svg className="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M12 3v10.55A4 4 0 1014 17V7h4V3h-6z" />
                            </svg>
                        </div>
                        <span className="font-bold text-text-primary text-lg tracking-tight">Antigravity</span>
                    </Link>
                )}
                {collapsed && (
                    <div className="w-full flex justify-center">
                        <div className="w-8 h-8 rounded-lg gradient-accent flex items-center justify-center shadow-md">
                            <svg className="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M12 3v10.55A4 4 0 1014 17V7h4V3h-6z" />
                            </svg>
                        </div>
                    </div>
                )}
                <button
                    onClick={onToggle}
                    className={`p-1.5 rounded-md text-text-tertiary hover:text-text-primary hover:bg-bg-surface transition-colors ${collapsed ? "hidden" : ""}`}
                    aria-label="Collapse sidebar"
                >
                    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M15 18l-6-6 6-6" />
                    </svg>
                </button>
            </div>

            {/* Navigation */}
            <nav className="flex-1 px-2 py-3 overflow-y-auto space-y-0.5">
                {NAV_ITEMS.map((item) => {
                    const active = isActive(item.href);
                    return (
                        <Link
                            key={item.href}
                            href={item.href}
                            className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-200
                                ${active
                                    ? "bg-accent-muted text-accent"
                                    : "text-text-secondary hover:text-text-primary hover:bg-bg-surface"
                                }
                                ${collapsed ? "justify-center px-0" : ""}
                            `}
                            title={collapsed ? t(item.labelKey) : undefined}
                        >
                            <NavIcon icon={item.icon} className={`w-5 h-5 flex-shrink-0 ${active ? "text-accent" : ""}`} />
                            {!collapsed && <span>{t(item.labelKey)}</span>}
                        </Link>
                    );
                })}
            </nav>

            {/* Bottom section */}
            <div className="px-2 pb-[calc(var(--player-height)+16px)] flex-shrink-0">
                {!collapsed && (
                    <div className="px-3 py-2 text-[10px] uppercase tracking-widest text-text-tertiary">
                        Antigravity v0.1
                    </div>
                )}
            </div>
        </aside>
    );
}
