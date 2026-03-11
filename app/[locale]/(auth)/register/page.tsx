"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Link } from "@/i18n/routing";
import { useTranslations } from "next-intl";

export default function RegisterPage() {
    const t = useTranslations("Auth");
    const tApi = useTranslations("API_Errors");

    const router = useRouter();

    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [name, setName] = useState("");
    const [error, setError] = useState("");
    const [success, setSuccess] = useState("");
    const [loading, setLoading] = useState(false);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError("");
        setSuccess("");
        setLoading(true);

        try {
            const res = await fetch("/api/auth/register", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email, password, name }),
            });

            const data = await res.json();

            if (!res.ok) {
                setError(tApi(data.message) || tApi("REGISTRATION_FAILED"));
            } else {
                setSuccess(tApi(data.message) || tApi("REGISTRATION_SUCCESS"));
                setTimeout(() => router.push("/login"), 2000);
            }
        } catch {
            setError(tApi("INTERNAL_ERROR"));
        } finally {
            setLoading(false);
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
                    <h1 className="text-2xl font-bold text-text-primary">{t("register_title")}</h1>
                    <p className="text-text-secondary text-sm mt-1">{t("register_subtitle")}</p>
                </div>

                {/* Form */}
                <form onSubmit={handleSubmit} className="space-y-3">
                    {error && (
                        <div className="p-3 rounded-lg bg-danger/10 border border-danger/20 text-danger text-sm text-center">
                            {error}
                        </div>
                    )}
                    {success && (
                        <div className="p-3 rounded-lg bg-success/10 border border-success/20 text-success text-sm text-center">
                            {success}
                        </div>
                    )}

                    <input
                        type="text"
                        placeholder={t("name_placeholder")}
                        className="w-full bg-bg-surface text-text-primary px-4 py-3 rounded-xl
                            border border-border-default outline-none
                            focus:border-accent focus:ring-1 focus:ring-accent/30
                            transition-all placeholder:text-text-placeholder text-sm"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                    />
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
                        minLength={6}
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
                            t("create_account")
                        )}
                    </button>
                </form>

                {/* Login link */}
                <p className="text-sm text-text-secondary mt-6 text-center">
                    {t("has_account")}{" "}
                    <Link href="/login" className="text-accent hover:text-accent-hover font-medium transition-colors">
                        {t("login_title")}
                    </Link>
                </p>
            </div>
        </div>
    );
}
