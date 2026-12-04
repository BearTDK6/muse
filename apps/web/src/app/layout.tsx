import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { SiteMobileNav, SiteSidebar } from "@/components/SiteNav";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});

export const metadata: Metadata = {
  title: "Company Poker Club",
  description:
    "Private multiplayer Texas Hold'em tournament platform for Company A.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${inter.variable} h-full antialiased`}>
      <body className="min-h-full bg-background text-text">
        <div className="flex min-h-screen flex-col">
          <SiteMobileNav />
          <div className="flex min-w-0 flex-1">
            <SiteSidebar />
            <div className="flex min-w-0 flex-1 flex-col">
              <header className="flex items-center justify-between border-b border-border bg-surface px-6 py-4">
                <p className="text-sm font-medium text-text-muted">
                  Company Poker Club
                </p>
                <p className="flex items-center gap-2 text-sm text-text-muted">
                  <span
                    className="inline-block h-2 w-2 rounded-full bg-success"
                    aria-label="Online"
                  />
                  Online
                </p>
              </header>
              <main className="flex-1 px-6 py-8">{children}</main>
            </div>
          </div>
        </div>
      </body>
    </html>
  );
}
