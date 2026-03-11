"use client";

import { useMemo, useState } from "react";
import { UnifiedReleaseItem } from "@/components/music/ReleaseCard";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { usePlayerStore } from "@/store/usePlayerStore";

type EntityType = "track" | "album" | "all";
type ProviderKey = "spotify" | "apple_music" | "youtube" | "yandex";
type ProviderCellStatus = "AVAILABLE" | "MISSING" | "UNKNOWN" | "CHECKING";
type ProviderDataSource = "live" | "cache" | "db_fallback" | "index";

interface ProviderDiagnostics {
    enabled: boolean;
    used: boolean;
    dataSource: ProviderDataSource;
    degradedReason?: string;
    latencyMs?: number;
    resultCountRaw?: number;
    evidenceBreakdown?: {
        confirmed: number;
        policy: number;
        all: number;
    };
}

interface ProviderCell {
    status: ProviderCellStatus;
    providerId?: string;
    url?: string;
    canPlay?: boolean;
    source?: ProviderDataSource;
    degradedReason?: string;
}

interface SearchTableItem {
    canonicalId: string;
    releaseItemId: string;
    entityType: "track" | "album";
    displayLine: string;
    meta: {
        durationMs?: number;
        releaseDate?: string;
        releaseYear?: number;
        evidenceMode?: "confirmed" | "policy" | "mixed";
        evidenceReason?: string | null;
    };
    providers: Partial<Record<ProviderKey, ProviderCell>>;
}

interface SearchApiResponse {
    success: boolean;
    results?: UnifiedReleaseItem[];
    table?: {
        providers: ProviderKey[];
        items: SearchTableItem[];
    };
    meta?: {
        providerDiagnostics?: Partial<Record<ProviderKey, ProviderDiagnostics>>;
    };
    error?: string;
}

const SOURCE_OPTIONS = [
    { value: "yandex_music,youtube_music", labelKey: "all_sources" },
    { value: "youtube_music", labelKey: "youtube_music" },
    { value: "yandex_music", labelKey: "yandex_music" },
];

const ENTITY_OPTIONS: Array<{ value: EntityType; labelKey: string }> = [
    { value: "all", labelKey: "all_types" },
    { value: "track", labelKey: "tracks" },
    { value: "album", labelKey: "albums" },
];

const SEARCH_FETCH_LIMIT = 500;
const SEARCH_PAGE_SIZE = 50;

function formatDuration(durationMs?: number): string | null {
    if (!durationMs || durationMs <= 0) return null;
    const totalSeconds = Math.round(durationMs / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function providerLabel(t: ReturnType<typeof useTranslations>, provider: ProviderKey): string {
    if (provider === "yandex") return t("yandex_music");
    if (provider === "youtube") return t("youtube_music");
    if (provider === "apple_music") return t("apple_music");
    return t("spotify");
}

function sourceLabel(source: ProviderDataSource): string {
    if (source === "db_fallback") return "fallback";
    return source;
}

function sourceBadgeClass(source: ProviderDataSource): string {
    if (source === "live") return "bg-emerald-500/15 text-emerald-300 border-emerald-400/30";
    if (source === "cache") return "bg-sky-500/15 text-sky-300 border-sky-400/30";
    if (source === "index") return "bg-amber-500/15 text-amber-300 border-amber-400/30";
    return "bg-orange-500/15 text-orange-300 border-orange-400/30";
}

function compactReason(reason: string): string {
    return reason
        .replace(/^YOUTUBE_/i, "")
        .replace(/^YANDEX_/i, "")
        .replace(/_/g, " ")
        .trim()
        .slice(0, 22)
        .toLowerCase();
}

function evidenceBadgeClass(evidenceMode: "confirmed" | "policy" | "mixed" | undefined): string {
    if (evidenceMode === "policy") return "border-amber-400/40 text-amber-300";
    return "border-emerald-400/40 text-emerald-300";
}

export default function SearchPage() {
    const t = useTranslations("Search");
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const { playItem } = usePlayerStore();

    const initialEntityType = searchParams.get("entityType");
    const [query, setQuery] = useState(searchParams.get("q") || "");
    const [entityType, setEntityType] = useState<EntityType>(
        initialEntityType === "track" || initialEntityType === "album" || initialEntityType === "all"
            ? initialEntityType
            : "all"
    );
    const [sources, setSources] = useState(searchParams.get("sources") || "yandex_music,youtube_music");
    const [homeMarket, setHomeMarket] = useState(searchParams.get("homeMarket") || "RU");
    const [compareMarkets, setCompareMarkets] = useState(searchParams.get("compareMarkets") || "US,GB,DE");
    const [missingOnly, setMissingOnly] = useState(searchParams.get("missingOnly") === "true");
    const [includePolicy, setIncludePolicy] = useState(searchParams.get("includePolicy") !== "false");

    const [rows, setRows] = useState<SearchTableItem[]>([]);
    const [providers, setProviders] = useState<ProviderKey[]>([]);
    const [providerDiagnostics, setProviderDiagnostics] = useState<Partial<Record<ProviderKey, ProviderDiagnostics>>>({});
    const [releaseItems, setReleaseItems] = useState<UnifiedReleaseItem[]>([]);
    const [visibleRowsCount, setVisibleRowsCount] = useState(SEARCH_PAGE_SIZE);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");

    const releaseItemMap = useMemo(
        () => new Map(releaseItems.map((item) => [item.id, item])),
        [releaseItems]
    );

    const handleSearch = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!query.trim()) return;

        const params = new URLSearchParams(searchParams.toString());
        params.set("q", query);
        params.set("entityType", entityType);
        params.set("sources", sources);
        params.set("homeMarket", homeMarket.toUpperCase());
        params.set("compareMarkets", compareMarkets.toUpperCase());
        params.set("missingOnly", String(missingOnly));
        params.set("includePolicy", String(includePolicy));
        params.set("limit", String(SEARCH_FETCH_LIMIT));
        router.push(`${pathname}?${params.toString()}`);

        setLoading(true);
        setError("");
        setProviderDiagnostics({});

        try {
            const res = await fetch(`/api/search?${params.toString()}`);
            const data = await res.json() as SearchApiResponse;

            if (data.success) {
                const nextRows = data.table?.items ?? [];
                setRows(nextRows);
                setProviders(data.table?.providers ?? []);
                setProviderDiagnostics(data.meta?.providerDiagnostics ?? {});
                setReleaseItems(data.results ?? []);
                setVisibleRowsCount(Math.min(SEARCH_PAGE_SIZE, nextRows.length));
            } else {
                setError(data.error || "Something went wrong.");
                setProviderDiagnostics({});
            }
        } catch {
            setError("Failed to fetch search results.");
            setProviderDiagnostics({});
        } finally {
            setLoading(false);
        }
    };

    const renderCell = (row: SearchTableItem, provider: ProviderKey) => {
        const cell = row.providers[provider];
        const diagnostics = providerDiagnostics[provider];
        const rowItem = releaseItemMap.get(row.releaseItemId);
        const source = cell?.source ?? diagnostics?.dataSource;
        const degradedReason = cell?.degradedReason ?? diagnostics?.degradedReason;
        const sourceValue: ProviderDataSource | null = source ?? null;
        const shouldShowSourceBadge = Boolean(sourceValue && sourceValue !== "live");
        const shouldShowReason = Boolean(degradedReason && sourceValue && sourceValue !== "live");
        const sourceBadge = shouldShowSourceBadge && sourceValue ? (
            <span
                className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${sourceBadgeClass(sourceValue)}`}
                title={`source: ${sourceLabel(sourceValue)}`}
            >
                {sourceLabel(sourceValue)}
            </span>
        ) : null;
        const reasonBadge = shouldShowReason ? (
            <span
                className="text-[10px] text-text-tertiary"
                title={degradedReason}
            >
                {compactReason(degradedReason ?? "")}
            </span>
        ) : null;

        if (!cell || cell.status === "MISSING") {
            return (
                <div className="flex flex-col items-center gap-0.5">
                    <span className="text-text-tertiary" title={t("status_missing")}>
                        —
                    </span>
                    {sourceBadge}
                    {reasonBadge}
                </div>
            );
        }

        if (cell.status === "UNKNOWN") {
            return (
                <div className="flex flex-col items-center gap-0.5">
                    <span className="text-text-tertiary" title={t("status_unknown")}>
                        ?
                    </span>
                    {sourceBadge}
                    {reasonBadge}
                </div>
            );
        }

        if (cell.status === "CHECKING") {
            return (
                <span className="text-text-tertiary" title={t("status_checking")}>
                    …
                </span>
            );
        }

        if (cell.canPlay && rowItem) {
            return (
                <div className="flex flex-col items-center gap-0.5">
                    <button
                        onClick={() => void playItem(rowItem)}
                        className="px-2.5 py-1 rounded-md text-xs font-medium border border-accent/40 text-accent
                            hover:bg-accent/10 transition-colors"
                        title={t("play")}
                    >
                        {t("play")}
                    </button>
                    {sourceBadge}
                    {reasonBadge}
                </div>
            );
        }

        if (cell.url) {
            return (
                <div className="flex flex-col items-center gap-0.5">
                    <a
                        href={cell.url}
                        target="_blank"
                        rel="noreferrer"
                        className="px-2.5 py-1 rounded-md text-xs font-medium border border-border-default text-text-primary
                            hover:bg-bg-surface transition-colors"
                        title={t("open")}
                    >
                        {t("open")}
                    </a>
                    {sourceBadge}
                    {reasonBadge}
                </div>
            );
        }

        return (
            <div className="flex flex-col items-center gap-0.5">
                <span className="text-text-secondary text-xs">{t("status_available")}</span>
                {sourceBadge}
                {reasonBadge}
            </div>
        );
    };

    const visibleRows = rows.slice(0, visibleRowsCount);
    const canLoadMoreRows = visibleRowsCount < rows.length;

    return (
        <div className="px-4 md:px-8 py-8">
            <div className="max-w-5xl mx-auto mb-8 animate-fade-in">
                <h1 className="text-3xl md:text-4xl font-black text-text-primary mb-6">{t("title")}</h1>

                <form onSubmit={handleSearch} className="space-y-4">
                    <div className="flex gap-2">
                        <div className="flex-1 relative">
                            <svg className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-text-tertiary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <circle cx="11" cy="11" r="8" />
                                <path d="m21 21-4.3-4.3" />
                            </svg>
                            <input
                                type="text"
                                className="w-full bg-bg-surface text-text-primary pl-12 pr-4 py-3.5 rounded-xl
                                    border border-border-default outline-none
                                    focus:border-accent focus:ring-1 focus:ring-accent/30
                                    transition-all text-base placeholder:text-text-placeholder"
                                placeholder={t("placeholder")}
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                            />
                        </div>
                        <button
                            type="submit"
                            disabled={loading || !query.trim()}
                            className="gradient-accent text-white font-semibold px-6 rounded-xl
                                transition-all hover:shadow-[var(--shadow-glow)] hover:scale-[1.02]
                                disabled:opacity-40 disabled:hover:scale-100 disabled:hover:shadow-none"
                        >
                            {loading ? (
                                <svg className="w-5 h-5 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                    <path d="M21 12a9 9 0 11-6.219-8.56" />
                                </svg>
                            ) : (
                                t("button")
                            )}
                        </button>
                    </div>

                    <div className="flex flex-wrap gap-2 items-center">
                        {ENTITY_OPTIONS.map((opt) => (
                            <button
                                key={opt.value}
                                type="button"
                                onClick={() => setEntityType(opt.value)}
                                className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-all duration-200
                                    ${entityType === opt.value
                                        ? "bg-accent/15 text-accent border-accent/30"
                                        : "bg-bg-surface text-text-secondary border-border-muted hover:border-border-default hover:text-text-primary"
                                    }`}
                            >
                                {t(opt.labelKey)}
                            </button>
                        ))}

                        <div className="w-px h-5 bg-border-muted mx-1" />

                        {SOURCE_OPTIONS.map((opt) => (
                            <button
                                key={opt.value}
                                type="button"
                                onClick={() => setSources(opt.value)}
                                className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-all duration-200
                                    ${sources === opt.value
                                        ? "bg-accent/15 text-accent border-accent/30"
                                        : "bg-bg-surface text-text-secondary border-border-muted hover:border-border-default hover:text-text-primary"
                                    }`}
                            >
                                {t(opt.labelKey)}
                            </button>
                        ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-4 text-sm">
                        <div className="flex items-center gap-2">
                            <label className="text-text-tertiary text-xs uppercase tracking-wider font-medium">{t("home_market")}</label>
                            <input
                                value={homeMarket}
                                onChange={(e) => setHomeMarket(e.target.value)}
                                className="w-14 bg-bg-surface border border-border-muted rounded-lg text-xs text-text-primary
                                    px-2 py-1.5 outline-none focus:border-accent transition-colors text-center uppercase"
                                placeholder="RU"
                                maxLength={2}
                            />
                        </div>
                        <div className="flex items-center gap-2">
                            <label className="text-text-tertiary text-xs uppercase tracking-wider font-medium">{t("compare_markets")}</label>
                            <input
                                value={compareMarkets}
                                onChange={(e) => setCompareMarkets(e.target.value)}
                                className="w-32 bg-bg-surface border border-border-muted rounded-lg text-xs text-text-primary
                                    px-2 py-1.5 outline-none focus:border-accent transition-colors uppercase"
                                placeholder="US,GB,DE"
                            />
                        </div>

                        <label className="flex items-center gap-2 text-text-secondary text-xs cursor-pointer group">
                            <input
                                type="checkbox"
                                checked={missingOnly}
                                onChange={(e) => setMissingOnly(e.target.checked)}
                                className="w-4 h-4 rounded border-border-default bg-bg-surface text-accent
                                    focus:ring-accent/30 focus:ring-2 cursor-pointer accent-[var(--accent)]"
                            />
                            <span className="group-hover:text-text-primary transition-colors">{t("missing_only")}</span>
                        </label>

                        <label className="flex items-center gap-2 text-text-secondary text-xs cursor-pointer group">
                            <input
                                type="checkbox"
                                checked={includePolicy}
                                onChange={(e) => setIncludePolicy(e.target.checked)}
                                className="w-4 h-4 rounded border-border-default bg-bg-surface text-accent
                                    focus:ring-accent/30 focus:ring-2 cursor-pointer accent-[var(--accent)]"
                            />
                            <span className="group-hover:text-text-primary transition-colors">
                                {includePolicy ? t("missing_include_inferred") : t("missing_confirmed_only")}
                            </span>
                        </label>
                    </div>
                </form>
            </div>

            {error && (
                <div className="max-w-5xl mx-auto mb-8 animate-fade-in">
                    <div className="p-4 rounded-xl bg-danger/10 border border-danger/20 text-danger text-sm text-center">
                        {error}
                    </div>
                </div>
            )}

            {!loading && rows.length > 0 && (
                <div className="max-w-5xl mx-auto rounded-xl border border-border-default bg-bg-elevated/40 overflow-auto animate-fade-in">
                    <table className="w-full table-fixed text-sm">
                        <thead className="sticky top-0 z-10 bg-bg-surface border-b border-border-default">
                            <tr>
                                <th className="text-left px-3 py-2 font-semibold text-text-secondary w-[42%]">{t("track_album")}</th>
                                {providers.map((provider) => {
                                    const diagnostics = providerDiagnostics[provider];
                                    return (
                                        <th key={provider} className="text-center px-2 py-2 font-semibold text-text-secondary">
                                            <div className="flex flex-col items-center gap-0.5">
                                                <span>{providerLabel(t, provider)}</span>
                                                {diagnostics && (
                                                    <span
                                                        className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${sourceBadgeClass(diagnostics.dataSource)}`}
                                                        title={`source: ${sourceLabel(diagnostics.dataSource)}`}
                                                    >
                                                        {sourceLabel(diagnostics.dataSource)}
                                                    </span>
                                                )}
                                                {diagnostics?.degradedReason && (
                                                    <span
                                                        className="text-[10px] font-normal text-text-tertiary"
                                                        title={diagnostics.degradedReason}
                                                    >
                                                        {compactReason(diagnostics.degradedReason)}
                                                    </span>
                                                )}
                                            </div>
                                        </th>
                                    );
                                })}
                            </tr>
                        </thead>
                        <tbody>
                            {visibleRows.map((row) => {
                                const duration = formatDuration(row.meta.durationMs);
                                const meta = [duration, row.meta.releaseDate].filter(Boolean).join(" · ");
                                const line = meta ? `${row.displayLine} · ${meta}` : row.displayLine;

                                return (
                                    <tr key={row.canonicalId} className="h-11 border-b border-border-muted/60 last:border-b-0">
                                        <td className="px-3 py-2">
                                            <div className="flex flex-col gap-1">
                                                <div className="truncate text-text-primary" title={line}>
                                                    {line}
                                                </div>
                                                {missingOnly && row.meta.evidenceMode ? (
                                                    <div className="flex items-center gap-2">
                                                        <span className={`inline-flex w-fit rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${evidenceBadgeClass(row.meta.evidenceMode)}`}>
                                                            {row.meta.evidenceMode === "policy" ? t("missing_evidence_inferred") : t("missing_evidence_confirmed_caps")}
                                                        </span>
                                                        {row.meta.evidenceReason ? (
                                                            <span className="text-[10px] text-text-tertiary">{compactReason(row.meta.evidenceReason)}</span>
                                                        ) : null}
                                                    </div>
                                                ) : null}
                                            </div>
                                        </td>
                                        {providers.map((provider) => (
                                            <td key={`${row.canonicalId}:${provider}`} className="px-2 py-2 text-center">
                                                {renderCell(row, provider)}
                                            </td>
                                        ))}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}

            {!loading && canLoadMoreRows && (
                <div className="max-w-5xl mx-auto mt-4 flex justify-center animate-fade-in">
                    <button
                        type="button"
                        onClick={() => setVisibleRowsCount((prev) => Math.min(prev + SEARCH_PAGE_SIZE, rows.length))}
                        className="px-5 py-2 rounded-xl border border-border-default text-sm font-medium text-text-primary
                            bg-bg-surface hover:bg-bg-elevated transition-colors"
                    >
                        {t("load_more")}
                    </button>
                </div>
            )}

            {loading && (
                <div className="max-w-5xl mx-auto rounded-xl border border-border-default overflow-hidden animate-pulse">
                    <div className="h-11 bg-bg-surface border-b border-border-default" />
                    {Array.from({ length: 10 }).map((_, i) => (
                        <div key={i} className="h-11 border-b border-border-muted/50 bg-bg-elevated/30" />
                    ))}
                </div>
            )}

            {!loading && rows.length === 0 && searchParams.has("q") && !error && (
                <div className="text-center py-20 text-text-tertiary animate-fade-in">
                    <svg className="w-12 h-12 mx-auto mb-4 text-text-tertiary/50" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                        <circle cx="11" cy="11" r="8" />
                        <path d="m21 21-4.3-4.3" />
                    </svg>
                    <p className="text-lg font-medium">{t("no_results")}</p>
                </div>
            )}
        </div>
    );
}
