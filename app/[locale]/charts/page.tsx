import { ReleaseCard, UnifiedReleaseItem } from "@/components/music/ReleaseCard";
import { PlayAllButton } from "@/components/music/PlayAllButton";
import { getChartsReleases } from "@/lib/services/discoveryService";
import { getTranslations } from "next-intl/server";

export default async function ChartsPage() {
    const t = await getTranslations("Discovery");
    let releases: UnifiedReleaseItem[] = [];

    try {
        releases = (await getChartsReleases(30)) as UnifiedReleaseItem[];
    } catch (error) {
        console.error("Failed to load charts", error);
    }

    return (
        <div className="px-4 md:px-8 py-8">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-8 animate-fade-in">
                <div>
                    <h1 className="text-3xl md:text-4xl font-black text-text-primary flex items-center gap-3">
                        <svg className="w-8 h-8 text-blue-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M18 20V10" />
                            <path d="M12 20V4" />
                            <path d="M6 20v-6" />
                        </svg>
                        {t("charts_title")}
                    </h1>
                    <p className="text-text-secondary mt-1">{t("charts_subtitle")}</p>
                </div>
                <PlayAllButton items={releases} />
            </div>

            {/* Ranked grid */}
            {releases.length > 0 ? (
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 stagger-children">
                    {releases.map((item, index) => (
                        <div key={item.id} className="relative">
                            <div className="absolute -top-2 -left-2 z-10
                                w-7 h-7 rounded-full flex items-center justify-center
                                text-xs font-bold shadow-md
                                gradient-accent text-white border-2 border-bg-base">
                                {index + 1}
                            </div>
                            <ReleaseCard item={item} />
                        </div>
                    ))}
                </div>
            ) : (
                <div className="text-center py-20 text-text-tertiary animate-fade-in">
                    <p className="text-lg font-medium">{t("no_results")}</p>
                </div>
            )}
        </div>
    );
}
