"use client";

import { useState, Suspense } from "react";
import { signIn } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import { Link } from "@/i18n/routing";
import { useTranslations } from "next-intl";
import TelegramLoginWidget from "@/components/TelegramLoginWidget";

function LoginForm() {
    const t = useTranslations("Auth");
    const tApi = useTranslations("API_Errors");

    const router = useRouter();
    const searchParams = useSearchParams();
    const callbackUrl = searchParams.get("callbackUrl") || "/";

    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError("");
        setLoading(true);

        const res = await signIn("credentials", {
            redirect: false,
            email,
            password,
        });

        setLoading(false);

        if (res?.error) {
            setError(tApi("INVALID_INPUT"));
        } else {
            router.push(callbackUrl);
        }
    };

    return (
        <div className="min-h-[80vh] flex items-center justify-center px-4">
            <div className="w-full max-w-sm animate-fade-in-scale">
                {/* Logo */}
                <div className="text-center mb-8">
                    <div className="w-12 h-12 rounded-xl gradient-accent mx-auto mb-4 flex items-center justify-center shadow-lg">
                        <svg className="w-6 h-6 text-white" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 3v10.55A4 4 0 1014 17V7h4V3h-6z" />
                        </svg>
                    </div>
                    <h1 className="text-2xl font-bold text-text-primary">{t("login_title")}</h1>
                    <p className="text-text-secondary text-sm mt-1">{t("login_subtitle")}</p>
                </div>

                {/* Form */}
                <form onSubmit={handleSubmit} className="space-y-3">
                    {error && (
                        <div className="p-3 rounded-lg bg-danger/10 border border-danger/20 text-danger text-sm text-center">
                            {error}
                        </div>
                    )}

                    <input
                        type="email"
                        placeholder={t("email_placeholder")}
                        required
                        className="w-full bg-bg-surface text-text-primary px-4 py-3 rounded-xl
                            border border-border-default outline-none
                            focus:border-accent focus:ring-1 focus:ring-accent/30
                            transition-all placeholder:text-text-placeholder text-sm"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                    />
                    <input
                        type="password"
                        placeholder={t("password_placeholder")}
                        required
                        className="w-full bg-bg-surface text-text-primary px-4 py-3 rounded-xl
                            border border-border-default outline-none
                            focus:border-accent focus:ring-1 focus:ring-accent/30
                            transition-all placeholder:text-text-placeholder text-sm"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                        type="submit"
                        disabled={loading}
                        className="w-full gradient-accent text-white font-semibold py-3 rounded-xl
                            transition-all hover:shadow-[var(--shadow-glow)] hover:scale-[1.01]
                            disabled:opacity-50 disabled:hover:scale-100 text-sm"
                    >
                        {loading ? (
                            <svg className="w-5 h-5 animate-spin mx-auto" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <path d="M21 12a9 9 0 11-6.219-8.56" />
                            </svg>
                        ) : (
                            t("sign_in_button")
                        )}
                    </button>
                </form>

                {/* Divider */}
                <div className="flex items-center my-6">
                    <div className="flex-1 h-px bg-border-muted" />
                    <span className="px-3 text-xs text-text-tertiary">or</span>
                    <div className="flex-1 h-px bg-border-muted" />
                </div>

                {/* Telegram */}
                <div className="flex justify-center">
                    <TelegramLoginWidget botName={process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME || "your_bot_username"} />
                </div>

                {/* Register link */}
                <p className="text-sm text-text-secondary mt-6 text-center">
                    {t("no_account")}{" "}
                    <Link href="/register" className="text-accent hover:text-accent-hover font-medium transition-colors">
                        {t("register_title")}
                    </Link>
                </p>
            </div>
        </div>
    );
}

export default function LoginPage() {
    return (
        <Suspense
            fallback={
                <div className="min-h-[80vh] flex items-center justify-center">
                    <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
                </div>
            }
        >
            <LoginForm />
        </Suspense>
    );
}
