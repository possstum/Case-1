import { ReleaseCard, UnifiedReleaseItem } from "@/components/music/ReleaseCard";
import { PlayAllButton } from "@/components/music/PlayAllButton";
import { getNewReleases } from "@/lib/services/discoveryService";
import { getTranslations } from "next-intl/server";

export default async function NewPage() {
    const t = await getTranslations("Discovery");
    let releases: UnifiedReleaseItem[] = [];

    try {
        releases = (await getNewReleases(20)) as UnifiedReleaseItem[];
    } catch (error) {
        console.error("Failed to load new releases", error);
    }

    return (
        <div className="px-4 md:px-8 py-8">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-8 animate-fade-in">
                <div>
                    <h1 className="text-3xl md:text-4xl font-black text-text-primary flex items-center gap-3">
                        <svg className="w-8 h-8 text-emerald-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                        </svg>
                        {t("new_title")}
                    </h1>
                    <p className="text-text-secondary mt-1">{t("new_subtitle")}</p>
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
