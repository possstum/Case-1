import { Link } from "@/i18n/routing";
import { getTranslations } from "next-intl/server";
import { getHotReleases } from "@/lib/services/discoveryService";
import { ReleaseCard, UnifiedReleaseItem } from "@/components/music/ReleaseCard";
import { PlayAllButton } from "@/components/music/PlayAllButton";
import { performSearch } from "@/lib/services/searchService";

async function getLandingQuickListen(): Promise<UnifiedReleaseItem[]> {
    try {
        const hot = (await getHotReleases(10)) as UnifiedReleaseItem[];
        if (hot.length > 0) {
            return hot;
        }
    } catch (error) {
        console.error("Failed to load landing quick listen from discovery", error);
    }

    const fallbackQueries = ["global hits", "top music", "viral songs"];
    for (const query of fallbackQueries) {
        try {
            const fallback = await performSearch({
                requestId: crypto.randomUUID(),
                q: query,
                entityType: "track",
                types: "track",
                sources: "youtube,yandex",
                homeMarket: "RU",
                compareMarkets: ["US", "GB", "DE"],
                missingOnly: false,
                limit: 10,
                offset: 0,
                maxPerSource: 30,
            });

            if (fallback.results.length > 0) {
                return fallback.results as UnifiedReleaseItem[];
            }
        } catch (error) {
            console.error(`Landing fallback search failed for "${query}"`, error);
        }
    }

    return [];
}

export default async function Home() {
    const t = await getTranslations("Home");
    const quickListen = await getLandingQuickListen();

    const SECTIONS = [
        {
            href: "/search" as const,
            titleKey: "search_title",
            descKey: "search_desc",
            gradient: "from-violet-600/20 to-transparent",
            icon: (
                <svg className="w-8 h-8 text-accent" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                </svg>
            ),
        },
        {
            href: "/hot" as const,
            titleKey: "hot_title",
            descKey: "hot_desc",
            gradient: "from-orange-600/20 to-transparent",
            icon: (
                <svg className="w-8 h-8 text-orange-400" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 23a7.5 7.5 0 01-5.138-12.963C8.204 8.774 11.5 6.5 11 1.5c6 4 9 8 3 14 1 0 2.5 0 5-2.47.27.68.5 1.43.5 2.47 0 4.14-3.36 7.5-7.5 7.5z" />
                </svg>
            ),
        },
        {
            href: "/new" as const,
            titleKey: "new_title",
            descKey: "new_desc",
            gradient: "from-emerald-600/20 to-transparent",
            icon: (
                <svg className="w-8 h-8 text-emerald-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                </svg>
            ),
        },
        {
            href: "/charts" as const,
            titleKey: "charts_title",
            descKey: "charts_desc",
            gradient: "from-blue-600/20 to-transparent",
            icon: (
                <svg className="w-8 h-8 text-blue-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M18 20V10" />
                    <path d="M12 20V4" />
                    <path d="M6 20v-6" />
                </svg>
            ),
        },
        {
            href: "/for-you" as const,
            titleKey: "for_you_title",
            descKey: "for_you_desc",
            gradient: "from-pink-600/20 to-transparent",
            icon: (
                <svg className="w-8 h-8 text-pink-400" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
                </svg>
            ),
        },
        {
            href: "/missing" as const,
            titleKey: "missing_title",
            descKey: "missing_desc",
            gradient: "from-red-600/20 to-transparent",
            icon: (
                <svg className="w-8 h-8 text-red-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10" />
                    <path d="m15 9-6 6" />
                    <path d="m9 9 6 6" />
                </svg>
            ),
        },
    ];

    return (
        <div className="min-h-[80vh] px-4 md:px-8 py-10 md:py-16">
            {/* Hero */}
            <section className="mb-14 animate-slide-up">
                <p className="text-[10px] uppercase tracking-[0.3em] text-text-tertiary mb-3 font-semibold">
                    {t("tagline")}
                </p>
                <h1 className="text-4xl md:text-5xl lg:text-6xl font-black leading-[1.1] max-w-2xl">
                    <span className="gradient-text">{t("hero_title_1")}</span>
                    <br />
                    {t("hero_title_2")}
                </h1>
                <p className="mt-5 text-text-secondary max-w-lg text-base md:text-lg leading-relaxed">
                    {t("hero_description")}
                </p>
            </section>

            {/* Quick listen section */}
            <section className="mb-14">
                <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-5">
                    <div>
                        <h2 className="text-2xl md:text-3xl font-black text-text-primary">
                            {t("listen_now_title")}
                        </h2>
                        <p className="text-text-secondary mt-1 text-sm md:text-base">
                            {t("listen_now_desc")}
                        </p>
                    </div>
                    <PlayAllButton items={quickListen} />
                </div>

                {quickListen.length > 0 ? (
                    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 stagger-children">
                        {quickListen.map((item) => (
                            <ReleaseCard key={item.id} item={item} />
                        ))}
                    </div>
                ) : (
                    <div className="text-center py-10 text-text-tertiary">
                        {t("listen_now_empty")}
                    </div>
                )}
            </section>

            {/* Discovery sections */}
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 stagger-children">
                {SECTIONS.map((s) => (
                    <Link
                        key={s.href}
                        href={s.href}
                        className={`group relative rounded-xl border border-border-subtle bg-bg-elevated/40 p-5
                            hover:bg-bg-surface hover:border-border-default
                            transition-all duration-300 ease-[var(--ease-out)]
                            overflow-hidden`}
                    >
                        {/* Gradient accent */}
                        <div className={`absolute inset-0 bg-gradient-to-br ${s.gradient} opacity-0 group-hover:opacity-100 transition-opacity duration-500`} />

                        <div className="relative flex items-start gap-4">
                            <div className="flex-shrink-0 mt-0.5">{s.icon}</div>
                            <div>
                                <h2 className="font-bold text-text-primary text-base mb-1 group-hover:text-white transition-colors">
                                    {t(s.titleKey)}
                                </h2>
                                <p className="text-sm text-text-secondary leading-relaxed">
                                    {t(s.descKey)}
                                </p>
                            </div>
                        </div>
                    </Link>
                ))}
            </section>
        </div>
    );
}
