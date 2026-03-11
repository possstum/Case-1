"use client";

import { useSession } from "next-auth/react";
import { Link } from "@/i18n/routing";
import LanguageSwitcher from "@/components/LanguageSwitcher";

interface HeaderProps {
    onMenuToggle: () => void;
    sidebarCollapsed: boolean;
}

export function Header({ onMenuToggle, sidebarCollapsed }: HeaderProps) {
    const { data: session } = useSession();

    return (
        <header
            className={`sticky top-0 z-30 h-[var(--header-height)] flex items-center justify-between px-4 md:px-6
                glass-strong transition-all duration-300`}
        >
            {/* Left: mobile menu + expand button */}
            <div className="flex items-center gap-2">
                {/* Mobile hamburger */}
                <button
                    onClick={onMenuToggle}
                    className="md:hidden p-2 rounded-lg text-text-secondary hover:text-text-primary hover:bg-bg-surface transition-colors"
                    aria-label="Toggle menu"
                >
                    <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                        <line x1="3" y1="6" x2="21" y2="6" />
                        <line x1="3" y1="12" x2="21" y2="12" />
                        <line x1="3" y1="18" x2="21" y2="18" />
                    </svg>
                </button>

                {/* Desktop: expand sidebar button (only when collapsed) */}
                {sidebarCollapsed && (
                    <button
                        onClick={onMenuToggle}
                        className="hidden md:flex p-2 rounded-lg text-text-secondary hover:text-text-primary hover:bg-bg-surface transition-colors"
                        aria-label="Expand sidebar"
                    >
                        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                            <line x1="3" y1="6" x2="21" y2="6" />
                            <line x1="3" y1="12" x2="21" y2="12" />
                            <line x1="3" y1="18" x2="21" y2="18" />
                        </svg>
                    </button>
                )}

                {/* Mobile logo */}
                <Link href="/" className="md:hidden flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg gradient-accent flex items-center justify-center">
                        <svg className="w-3.5 h-3.5 text-white" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 3v10.55A4 4 0 1014 17V7h4V3h-6z" />
                        </svg>
                    </div>
                    <span className="font-bold text-text-primary text-base">Antigravity</span>
                </Link>
            </div>

            {/* Right: actions */}
            <div className="flex items-center gap-2">
                <LanguageSwitcher />

                {session?.user ? (
                    <div className="flex items-center gap-2 ml-1">
                        <div className="w-8 h-8 rounded-full bg-accent/20 flex items-center justify-center text-accent font-semibold text-sm">
                            {(session.user.name?.[0] || session.user.email?.[0] || "U").toUpperCase()}
                        </div>
                    </div>
                ) : (
                    <Link
                        href="/login"
                        className="text-sm font-semibold text-text-primary bg-accent hover:bg-accent-hover px-4 py-2 rounded-full transition-colors"
                    >
                        Sign In
                    </Link>
                )}
            </div>
        </header>
    );
}
