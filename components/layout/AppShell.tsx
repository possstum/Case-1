"use client";

import { useState, useCallback, useEffect } from "react";
import { Sidebar } from "./Sidebar";
import { Header } from "./Header";
import { MobileNav } from "./MobileNav";

export function AppShell({ children }: { children: React.ReactNode }) {
    const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

    const toggleSidebar = useCallback(() => {
        setSidebarCollapsed((prev) => !prev);
    }, []);

    const toggleMobileMenu = useCallback(() => {
        setMobileMenuOpen((prev) => !prev);
    }, []);

    // Close mobile menu on route change (via listening to clicks on links)
    useEffect(() => {
        if (!mobileMenuOpen) return;

        const handler = () => setMobileMenuOpen(false);
        // Close on any navigation
        window.addEventListener("popstate", handler);
        return () => window.removeEventListener("popstate", handler);
    }, [mobileMenuOpen]);

    return (
        <div className="flex min-h-screen">
            {/* Sidebar (desktop/tablet) */}
            <Sidebar collapsed={sidebarCollapsed} onToggle={toggleSidebar} />

            {/* Mobile sidebar overlay */}
            {mobileMenuOpen && (
                <>
                    <div
                        className="fixed inset-0 bg-black/60 z-50 md:hidden"
                        onClick={toggleMobileMenu}
                    />
                    <aside className="fixed top-0 left-0 h-full w-[var(--sidebar-width)] z-50 md:hidden
                        bg-bg-inset border-r border-border-muted animate-fade-in overflow-y-auto">
                        <Sidebar collapsed={false} onToggle={toggleMobileMenu} />
                    </aside>
                </>
            )}

            {/* Main content area */}
            <div
                className={`flex-1 flex flex-col min-h-screen transition-all duration-300
                    ${sidebarCollapsed ? "md:ml-[var(--sidebar-collapsed)]" : "md:ml-[var(--sidebar-width)]"}`}
            >
                <Header
                    onMenuToggle={sidebarCollapsed ? toggleSidebar : toggleMobileMenu}
                    sidebarCollapsed={sidebarCollapsed}
                />

                <main
                    className="flex-1 overflow-y-auto pb-[calc(var(--player-height)+var(--mobile-nav-height)+16px)]
                        md:pb-[calc(var(--player-height)+16px)]"
                >
                    {children}
                </main>
            </div>

            {/* Mobile bottom tabs */}
            <MobileNav />
        </div>
    );
}
