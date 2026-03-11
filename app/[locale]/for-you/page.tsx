import { ReleaseCard, UnifiedReleaseItem } from "@/components/music/ReleaseCard";
import { Link } from "@/i18n/routing";
import { getServerSession } from "@/lib/auth";
import { PlayAllButton } from "@/components/music/PlayAllButton";
import { getForYouReleases } from "@/lib/services/discoveryService";
import { getTranslations } from "next-intl/server";

export default async function ForYouPage() {
    const t = await getTranslations("Discovery");
    const session = await getServerSession();

    let releases: UnifiedReleaseItem[] = [];
    let isColdStart = false;

    if (session?.user?.id) {
        try {
            const data = await getForYouReleases(session.user.id, 20);
            releases = data.results as UnifiedReleaseItem[];
            isColdStart = data.coldStart;
        } catch (error) {
            console.error("Failed to load for-you recommendations", error);
        }
    }

    return (
        <div className="px-4 md:px-8 py-8">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-8 animate-fade-in">
                <div>
                    <h1 className="text-3xl md:text-4xl font-black text-text-primary flex items-center gap-3">
                        <svg className="w-8 h-8 text-pink-400" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
                        </svg>
                        {t("for_you_title")}
                    </h1>
                    <p className="text-text-secondary mt-1">{t("for_you_subtitle")}</p>
                </div>
                {releases.length > 0 && <PlayAllButton items={releases} />}
            </div>

            {/* Not signed in */}
            {!session ? (
                <div className="max-w-md mx-auto text-center py-16 animate-fade-in">
                    <div className="w-16 h-16 rounded-2xl gradient-accent mx-auto mb-5 flex items-center justify-center">
                        <svg className="w-8 h-8 text-white" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
                        </svg>
                    </div>
                    <h3 className="text-xl font-bold text-text-primary mb-2">{t("sign_in_prompt")}</h3>
                    <p className="text-text-secondary mb-6 text-sm">{t("sign_in_description")}</p>
                    <Link
                        href="/login"
                        className="inline-flex gradient-accent text-white px-6 py-2.5 rounded-full font-semibold
                            hover:shadow-[var(--shadow-glow)] transition-all"
                    >
                        Sign In
                    </Link>
                </div>
            ) : isColdStart ? (
                <div className="max-w-md mx-auto text-center py-16 animate-fade-in">
                    <div className="w-16 h-16 rounded-2xl bg-bg-surface mx-auto mb-5 flex items-center justify-center">
                        <svg className="w-8 h-8 text-text-tertiary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                            <path d="M9 18V5l12-2v13" />
                            <circle cx="6" cy="18" r="3" />
                            <circle cx="18" cy="16" r="3" />
                        </svg>
                    </div>
                    <h3 className="text-xl font-bold text-text-primary mb-2">{t("cold_start")}</h3>
                </div>
            ) : (
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 stagger-children">
                    {releases.map((item) => (
                        <ReleaseCard key={item.id} item={item} />
                    ))}
                </div>
            )}
        </div>
    );
}
