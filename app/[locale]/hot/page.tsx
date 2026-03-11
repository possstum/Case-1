import { ReleaseCard, UnifiedReleaseItem } from "@/components/music/ReleaseCard";
import { PlayAllButton } from "@/components/music/PlayAllButton";
import { getHotReleases } from "@/lib/services/discoveryService";
import { getTranslations } from "next-intl/server";

export default async function HotPage() {
    const t = await getTranslations("Discovery");
    let releases: UnifiedReleaseItem[] = [];

    try {
        releases = (await getHotReleases(20)) as UnifiedReleaseItem[];
    } catch (error) {
        console.error("Failed to load hot releases", error);
    }

    return (
        <div className="px-4 md:px-8 py-8">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-8 animate-fade-in">
                <div>
                    <h1 className="text-3xl md:text-4xl font-black text-text-primary flex items-center gap-3">
                        <svg className="w-8 h-8 text-orange-400" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 23a7.5 7.5 0 01-5.138-12.963C8.204 8.774 11.5 6.5 11 1.5c6 4 9 8 3 14 1 0 2.5 0 5-2.47.27.68.5 1.43.5 2.47 0 4.14-3.36 7.5-7.5 7.5z" />
                        </svg>
                        {t("hot_title")}
                    </h1>
                    <p className="text-text-secondary mt-1">{t("hot_subtitle")}</p>
                </div>
                <PlayAllButton items={releases} />
            </div>

            {/* Grid */}
            {releases.length > 0 ? (
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 stagger-children">
                    {releases.map((item) => (
                        <ReleaseCard key={item.id} item={item} />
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
