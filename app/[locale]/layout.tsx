import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "../globals.css";

import { NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { routing } from "@/i18n/routing";
import { GlobalPlayer } from "@/components/music/GlobalPlayer";
import { AppShell } from "@/components/layout/AppShell";
import { SessionProvider } from "@/components/layout/SessionProvider";

const inter = Inter({
  subsets: ["latin", "cyrillic"],
  variable: "--font-inter",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Antigravity — Market-Aware Music Discovery",
  description:
    "Compare music catalog availability across markets. Discover what's missing in your region and play it instantly in one unified player.",
};

export default async function RootLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}>) {
  const { locale } = await params;

  if (!(routing.locales as readonly string[]).includes(locale)) {
    notFound();
  }

  setRequestLocale(locale);
  const messages = await getMessages();

  return (
    <html lang={locale} className={inter.variable}>
      <body className="antialiased">
        <SessionProvider>
          <NextIntlClientProvider messages={messages}>
            <AppShell>{children}</AppShell>
            <GlobalPlayer />
          </NextIntlClientProvider>
        </SessionProvider>
      </body>
    </html>
  );
}
