import Link from "next/link";
import { getTranslations } from "next-intl/server";
import {
    detectMissingRuMode,
    MissingRuQuery,
    MissingRuResponse,
    getMissingRuReleases,
    normalizeMissingRuQuery,
    toMissingRuQueryParams,
} from "@/lib/services/missingRuService";
import { logger } from "@/lib/observability/logger";
import { getEnabledCatalogProviders } from "@/lib/config/runtimeEnv";
import { MissingTracksButton } from "@/components/missing/MissingTracksButton";

type SearchParams = Record<string, string | string[] | undefined>;

type MissingPageProps = {
    searchParams?: Promise<SearchParams>;
};

export const dynamic = "force-dynamic";

function scoreCell(score: number, isMissing: boolean) {
    if (!isMissing) return "text-text-tertiary";
    if (score >= 75) return "text-emerald-300";
    if (score >= 50) return "text-amber-300";
    return "text-orange-300";
}

function evidenceBadgeClass(evidence: "confirmed" | "policy" | "unknown" | "mixed") {
    if (evidence === "confirmed") return "border-emerald-400/40 text-emerald-300";
    if (evidence === "policy") return "border-amber-400/40 text-amber-300";
    if (evidence === "mixed") return "border-cyan-400/40 text-cyan-300";
    return "border-slate-500/40 text-slate-300";
}

function buildPageHref(params: MissingRuQuery, offset: number): string {
    const queryParams = new URLSearchParams({
        ...toMissingRuQueryParams(params),
        offset: String(Math.max(0, offset)),
    });
    return `?${queryParams.toString()}`;
}

function dateInputValue(value?: Date): string {
    if (!value) return "";
    return value.toISOString().slice(0, 10);
}

function compactEvidenceReason(reason: string | null): string {
    if (!reason) return "";
    return reason
        .replace(/_/g, " ")
        .toLowerCase()
        .slice(0, 30);
}

export default async function MissingPage({ searchParams }: MissingPageProps) {
    const t = await getTranslations("Discovery");
    const enabledProviders = new Set(getEnabledCatalogProviders());
    const showSpotify = enabledProviders.has("spotify");
    const showYouTube = enabledProviders.has("youtube");
    const showApple = enabledProviders.has("apple_music");
    const showYandex = enabledProviders.has("yandex");
    const providerColumnCount = [showSpotify, showYouTube, showApple, showYandex].filter(Boolean).length;
    const emptyStateColSpan = 6 + providerColumnCount;
    const query = normalizeMissingRuQuery((await searchParams) ?? {});

    let result: MissingRuResponse;
    let loadError = false;

    try {
        result = await getMissingRuReleases(query);
    } catch (error) {
        loadError = true;
        logger.error("Missing page failed to load releases", error, {
            path: "/[locale]/missing",
            query: toMissingRuQueryParams(query),
        });

        result = {
            mode: detectMissingRuMode(query),
            evidenceMode: "mixed",
            items: [],
            meta: {
                total: 0,
                offset: query.offset,
                limit: query.limit,
                totalConfirmed: 0,
                totalPolicy: 0,
                totalAll: 0,
                policyConfidenceBreakdown: {
                    HIGH: 0,
                    MEDIUM: 0,
                },
            },
            releases: [],
            total: 0,
            limit: query.limit,
            offset: query.offset,
            has_more: false,
        };
    }

    const mode = result.mode;
    const items = result.items.length > 0 || result.releases.length === 0
        ? result.items
        : result.releases;
    const total = result.meta?.total ?? result.total;
    const hasMore = result.meta
        ? result.meta.offset + result.meta.limit < result.meta.total
        : result.has_more;

    const pageStart = items.length > 0 ? query.offset + 1 : 0;
    const pageEnd = items.length > 0 ? query.offset + items.length : 0;
    const prevOffset = Math.max(0, query.offset - query.limit);
    const nextOffset = query.offset + query.limit;

    return (
        <div className="px-4 md:px-8 py-8">
            {/* Header */}
            <div className="mb-8 animate-fade-in">
                <h1 className="text-3xl md:text-4xl font-black text-text-primary flex items-center gap-3">
                    <svg className="w-8 h-8 text-red-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="10" />
                        <path d="m15 9-6 6" />
                        <path d="m9 9 6 6" />
                    </svg>
                    {t("missing_title")}
                </h1>
                <p className="text-text-secondary mt-1">{t("missing_subtitle")}</p>
            </div>

            <form className="rounded-xl border border-border-muted bg-bg-surface/30 p-4 md:p-5 mb-6 animate-fade-in" method="GET">
                <input type="hidden" name="offset" value="0" />

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                    <label className="text-xs text-text-tertiary uppercase tracking-wide">
                        {t("missing_home_market")}
                        <input
                            name="homeMarket"
                            defaultValue={query.homeMarket}
                            maxLength={2}
                            className="mt-1 w-full rounded-lg border border-border-muted bg-bg-surface px-3 py-2 text-sm text-text-primary uppercase"
                            placeholder="RU"
                        />
                    </label>

                    <label className="text-xs text-text-tertiary uppercase tracking-wide">
                        {t("missing_compare_markets")}
                        <input
                            name="compareMarkets"
                            defaultValue={query.compareMarkets.join(",")}
                            className="mt-1 w-full rounded-lg border border-border-muted bg-bg-surface px-3 py-2 text-sm text-text-primary uppercase"
                            placeholder={t("missing_compare_markets_placeholder")}
                        />
                    </label>

                    <label className="text-xs text-text-tertiary uppercase tracking-wide">
                        {t("missing_filter_platform")}
                        <select
                            name="platform"
                            defaultValue={query.platform ?? ""}
                            className="mt-1 w-full rounded-lg border border-border-muted bg-bg-surface px-3 py-2 text-sm text-text-primary"
                        >
                            <option value="">{t("missing_platform_all")}</option>
                            {showSpotify && <option value="spotify">Spotify</option>}
                            {showYouTube && <option value="youtube_music">YouTube Music</option>}
                            {showApple && <option value="apple_music">Apple Music</option>}
                            {showYandex && <option value="yandex_music">Yandex Music</option>}
                        </select>
                    </label>

                    <label className="text-xs text-text-tertiary uppercase tracking-wide">
                        {t("missing_filter_evidence")}
                        <select
                            name="includePolicy"
                            defaultValue={String(query.includePolicy)}
                            className="mt-1 w-full rounded-lg border border-border-muted bg-bg-surface px-3 py-2 text-sm text-text-primary"
                        >
                            <option value="false">{t("missing_confirmed_only")}</option>
                            <option value="true">{t("missing_include_inferred")}</option>
                        </select>
                    </label>

                    <label className="text-xs text-text-tertiary uppercase tracking-wide">
                        Policy Tier
                        <select
                            name="policyConfidence"
                            defaultValue={query.policyConfidence}
                            className="mt-1 w-full rounded-lg border border-border-muted bg-bg-surface px-3 py-2 text-sm text-text-primary"
                        >
                            <option value="high">HIGH only</option>
                            <option value="all">HIGH + MEDIUM</option>
                            <option value="medium">MEDIUM only</option>
                        </select>
                    </label>

                    <label className="text-xs text-text-tertiary uppercase tracking-wide">
                        {t("missing_filter_artist")}
                        <input
                            name="artist"
                            defaultValue={query.artist ?? ""}
                            placeholder={t("missing_filter_artist_placeholder")}
                            className="mt-1 w-full rounded-lg border border-border-muted bg-bg-surface px-3 py-2 text-sm text-text-primary"
                        />
                    </label>

                    <label className="text-xs text-text-tertiary uppercase tracking-wide">
                        {t("missing_filter_genre")}
                        <input
                            name="genre"
                            defaultValue={query.genre ?? ""}
                            placeholder={t("missing_filter_genre_placeholder")}
                            className="mt-1 w-full rounded-lg border border-border-muted bg-bg-surface px-3 py-2 text-sm text-text-primary"
                        />
                    </label>

                    <label className="text-xs text-text-tertiary uppercase tracking-wide">
                        {t("missing_filter_popularity")}
                        <input
                            type="number"
                            min={0}
                            max={100}
                            name="popularityMin"
                            defaultValue={typeof query.popularityMin === "number" ? String(query.popularityMin) : ""}
                            placeholder="0-100"
                            className="mt-1 w-full rounded-lg border border-border-muted bg-bg-surface px-3 py-2 text-sm text-text-primary"
                        />
                    </label>

                    <label className="text-xs text-text-tertiary uppercase tracking-wide">
                        {t("missing_filter_date_from")}
                        <input
                            type="date"
                            name="dateFrom"
                            defaultValue={dateInputValue(query.dateFrom)}
                            className="mt-1 w-full rounded-lg border border-border-muted bg-bg-surface px-3 py-2 text-sm text-text-primary"
                        />
                    </label>

                    <label className="text-xs text-text-tertiary uppercase tracking-wide">
                        {t("missing_filter_date_to")}
                        <input
                            type="date"
                            name="dateTo"
                            defaultValue={dateInputValue(query.dateTo)}
                            className="mt-1 w-full rounded-lg border border-border-muted bg-bg-surface px-3 py-2 text-sm text-text-primary"
                        />
                    </label>

                    <label className="text-xs text-text-tertiary uppercase tracking-wide">
                        {t("missing_sort_by")}
                        <select
                            name="sortBy"
                            defaultValue={query.sortBy}
                            className="mt-1 w-full rounded-lg border border-border-muted bg-bg-surface px-3 py-2 text-sm text-text-primary"
                        >
                            <option value="rating">{t("missing_sort_rating")}</option>
                            <option value="release_date">{t("missing_sort_release_date")}</option>
                            {showSpotify && <option value="spotify">{t("missing_sort_spotify")}</option>}
                            {showYouTube && <option value="youtube">{t("missing_sort_youtube")}</option>}
                            {showApple && <option value="apple">{t("missing_sort_apple")}</option>}
                            {showYandex && <option value="yandex">{t("missing_sort_yandex")}</option>}
                        </select>
                    </label>

                    <div className="grid grid-cols-2 gap-2">
                        <label className="text-xs text-text-tertiary uppercase tracking-wide">
                            {t("missing_sort_order")}
                            <select
                                name="sortOrder"
                                defaultValue={query.sortOrder}
                                className="mt-1 w-full rounded-lg border border-border-muted bg-bg-surface px-3 py-2 text-sm text-text-primary"
                            >
                                <option value="desc">{t("missing_sort_desc")}</option>
                                <option value="asc">{t("missing_sort_asc")}</option>
                            </select>
                        </label>

                        <label className="text-xs text-text-tertiary uppercase tracking-wide">
                            {t("missing_limit")}
                            <select
                                name="limit"
                                defaultValue={String(query.limit)}
                                className="mt-1 w-full rounded-lg border border-border-muted bg-bg-surface px-3 py-2 text-sm text-text-primary"
                            >
                                <option value="20">20</option>
                                <option value="30">30</option>
                                <option value="50">50</option>
                                <option value="100">100</option>
                            </select>
                        </label>
                    </div>
                </div>

                <div className="mt-4 flex gap-2">
                    <button
                        type="submit"
                        className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90 transition-opacity"
                    >
                        {t("missing_apply")}
                    </button>
                    <Link
                        href="?"
                        className="rounded-lg border border-border-muted px-4 py-2 text-sm font-semibold text-text-secondary hover:text-text-primary transition-colors"
                    >
                        {t("missing_reset")}
                    </Link>
                </div>
            </form>

            {/* Table */}
            <div className="rounded-xl border border-border-muted overflow-hidden animate-fade-in">
                <div className="overflow-x-auto">
                    <table className="w-full text-sm min-w-[1100px]">
                        <thead>
                            <tr className="bg-bg-surface/80 border-b border-border-muted">
                                <th className="text-left px-4 py-3 text-text-tertiary text-xs uppercase tracking-wider font-semibold">#</th>
                                <th className="text-left px-4 py-3 text-text-tertiary text-xs uppercase tracking-wider font-semibold">{t("missing_release_id")}</th>
                                <th className="text-left px-4 py-3 text-text-tertiary text-xs uppercase tracking-wider font-semibold">{t("missing_artist")}</th>
                                <th className="text-left px-4 py-3 text-text-tertiary text-xs uppercase tracking-wider font-semibold">{t("missing_title_col")}</th>
                                <th className="text-left px-4 py-3 text-text-tertiary text-xs uppercase tracking-wider font-semibold">{t("missing_release_date")}</th>
                                {showSpotify && <th className="text-left px-4 py-3 text-text-tertiary text-xs uppercase tracking-wider font-semibold">Spotify</th>}
                                {showYouTube && <th className="text-left px-4 py-3 text-text-tertiary text-xs uppercase tracking-wider font-semibold">YouTube</th>}
                                {showApple && <th className="text-left px-4 py-3 text-text-tertiary text-xs uppercase tracking-wider font-semibold">Apple</th>}
                                {showYandex && <th className="text-left px-4 py-3 text-text-tertiary text-xs uppercase tracking-wider font-semibold">Yandex</th>}
                                <th className="text-left px-4 py-3 text-text-tertiary text-xs uppercase tracking-wider font-semibold">{t("missing_total_score")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {items.map((item, index) => {
                                const rowIndex = query.offset + index + 1;
                                const spotifyMissing = item.missing_platforms.includes("spotify");
                                const youtubeMissing = item.missing_platforms.includes("youtube_music");
                                const appleMissing = item.missing_platforms.includes("apple_music");
                                const yandexMissing = item.missing_platforms.includes("yandex_music");
                                const evidenceLabel = item.evidenceSummary === "policy"
                                    ? t("missing_evidence_inferred")
                                    : t("missing_evidence_confirmed_caps");
                                const evidenceReason = compactEvidenceReason(
                                    item.platforms.spotify.evidenceReason
                                    ?? item.platforms.youtube_music.evidenceReason
                                    ?? item.platforms.apple_music.evidenceReason
                                    ?? item.platforms.yandex_music.evidenceReason
                                    ?? null
                                );

                                return (
                                    <tr
                                        key={item.id}
                                        className="border-t border-border-subtle hover:bg-bg-surface/50 transition-colors"
                                    >
                                        <td className="px-4 py-3 text-text-tertiary text-xs">{rowIndex}</td>
                                        <td className="px-4 py-3 font-mono text-xs text-text-secondary">{item.id}</td>
                                        <td className="px-4 py-3 text-text-primary">{item.artist}</td>
                                        <td className="px-4 py-3 text-text-primary">
                                            <div className="flex flex-col gap-1">
                                                <span>{item.title}</span>
                                                <span className={`inline-flex w-fit rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${evidenceBadgeClass(item.evidenceSummary)}`}>
                                                    {evidenceLabel}
                                                </span>
                                                {evidenceReason ? (
                                                    <span className="text-[10px] text-text-tertiary">{evidenceReason}</span>
                                                ) : null}
                                                <MissingTracksButton releaseId={item.id} />
                                            </div>
                                        </td>
                                        <td className="px-4 py-3 text-text-secondary">{item.release_date}</td>
                                        {showSpotify && (
                                            <td className={`px-4 py-3 tabular-nums ${scoreCell(item.platforms.spotify.score, spotifyMissing)}`}>
                                                <div className="flex flex-col gap-1">
                                                    <span>{item.platforms.spotify.score.toFixed(1)}</span>
                                                    <span className={`inline-flex w-fit rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${evidenceBadgeClass(item.platforms.spotify.evidence)}`}>
                                                        {item.platforms.spotify.evidence === "confirmed"
                                                            ? t("missing_evidence_confirmed")
                                                            : item.platforms.spotify.evidence === "policy"
                                                                ? t("missing_evidence_policy")
                                                                : t("missing_evidence_unknown")}
                                                    </span>
                                                </div>
                                            </td>
                                        )}
                                        {showYouTube && (
                                            <td className={`px-4 py-3 tabular-nums ${scoreCell(item.platforms.youtube_music.score, youtubeMissing)}`}>
                                                <div className="flex flex-col gap-1">
                                                    <span>{item.platforms.youtube_music.score.toFixed(1)}</span>
                                                    <span className={`inline-flex w-fit rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${evidenceBadgeClass(item.platforms.youtube_music.evidence)}`}>
                                                        {item.platforms.youtube_music.evidence === "confirmed"
                                                            ? t("missing_evidence_confirmed")
                                                            : item.platforms.youtube_music.evidence === "policy"
                                                                ? t("missing_evidence_policy")
                                                                : t("missing_evidence_unknown")}
                                                    </span>
                                                </div>
                                            </td>
                                        )}
                                        {showApple && (
                                            <td className={`px-4 py-3 tabular-nums ${scoreCell(item.platforms.apple_music.score, appleMissing)}`}>
                                                <div className="flex flex-col gap-1">
                                                    <span>{item.platforms.apple_music.score.toFixed(1)}</span>
                                                    <span className={`inline-flex w-fit rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${evidenceBadgeClass(item.platforms.apple_music.evidence)}`}>
                                                        {item.platforms.apple_music.evidence === "confirmed"
                                                            ? t("missing_evidence_confirmed")
                                                            : item.platforms.apple_music.evidence === "policy"
                                                                ? t("missing_evidence_policy")
                                                                : t("missing_evidence_unknown")}
                                                    </span>
                                                </div>
                                            </td>
                                        )}
                                        {showYandex && (
                                            <td className={`px-4 py-3 tabular-nums ${scoreCell(item.platforms.yandex_music.score, yandexMissing)}`}>
                                                <div className="flex flex-col gap-1">
                                                    <span>{item.platforms.yandex_music.score.toFixed(1)}</span>
                                                    <span className={`inline-flex w-fit rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${evidenceBadgeClass(item.platforms.yandex_music.evidence)}`}>
                                                        {item.platforms.yandex_music.evidence === "confirmed"
                                                            ? t("missing_evidence_confirmed")
                                                            : item.platforms.yandex_music.evidence === "policy"
                                                                ? t("missing_evidence_policy")
                                                                : t("missing_evidence_unknown")}
                                                    </span>
                                                </div>
                                            </td>
                                        )}
                                        <td className="px-4 py-3 font-semibold text-text-primary tabular-nums">
                                            {item.total_score.toFixed(1)}
                                        </td>
                                    </tr>
                                );
                            })}
                            {items.length === 0 && (
                                <tr>
                                    <td className="px-4 py-16 text-center text-text-tertiary" colSpan={emptyStateColSpan}>
                                        {loadError ? (
                                            <>
                                                <p className="text-lg font-medium">{t("missing_api_error")}</p>
                                                <Link
                                                    href={buildPageHref(query, query.offset)}
                                                    className="mt-3 inline-flex rounded-lg border border-border-muted px-4 py-2 text-sm font-semibold text-text-secondary hover:text-text-primary transition-colors"
                                                >
                                                    {t("missing_retry")}
                                                </Link>
                                            </>
                                        ) : mode === "search" ? (
                                            <>
                                                <p className="text-lg font-medium">{t("missing_no_results_title")}</p>
                                                <p className="mt-1 text-sm">{t("missing_no_results_hint")}</p>
                                                <p className="mt-1 text-xs text-text-tertiary">{t("missing_no_results_evidence_hint")}</p>
                                                <Link
                                                    href="?"
                                                    className="mt-3 inline-flex rounded-lg border border-border-muted px-4 py-2 text-sm font-semibold text-text-secondary hover:text-text-primary transition-colors"
                                                >
                                                    {t("missing_reset")}
                                                </Link>
                                            </>
                                        ) : (
                                            <>
                                                <p className="text-lg font-medium">{t("no_results")}</p>
                                                <p className="mt-1 text-sm">{t("missing_try_filters")}</p>
                                            </>
                                        )}
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            <div className="mt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm">
                <p className="text-text-tertiary">
                    {t("missing_pagination", { from: pageStart, to: pageEnd, total })}
                </p>
                <div className="flex items-center gap-2">
                    <Link
                        href={buildPageHref(query, prevOffset)}
                        className={`rounded-lg border border-border-muted px-3 py-1.5 ${
                            query.offset === 0
                                ? "pointer-events-none opacity-50 text-text-tertiary"
                                : "text-text-primary hover:bg-bg-surface transition-colors"
                        }`}
                    >
                        {t("missing_prev")}
                    </Link>
                    <Link
                        href={buildPageHref(query, nextOffset)}
                        className={`rounded-lg border border-border-muted px-3 py-1.5 ${
                            hasMore
                                ? "text-text-primary hover:bg-bg-surface transition-colors"
                                : "pointer-events-none opacity-50 text-text-tertiary"
                        }`}
                    >
                        {t("missing_next")}
                    </Link>
                </div>
            </div>
        </div>
    );
}
