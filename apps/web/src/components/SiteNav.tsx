"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * App shell navigation (PRD §5.2). Font weight 500 for navigation (§5.1).
 * Renders as a sidebar on desktop and a top bar on mobile.
 */
const NAV_ITEMS = [
  { href: "/", label: "Dashboard" },
  { href: "/tournaments", label: "Tournaments" },
  { href: "/game-room", label: "Game Room" },
  { href: "/leaderboard", label: "Leaderboard" },
  { href: "/profile", label: "Profile" },
] as const;

function NavLinks() {
  const pathname = usePathname();

  return NAV_ITEMS.map((item) => {
    const active =
      item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={`rounded-md px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
          active
            ? "bg-primary text-white"
            : "text-text-muted hover:bg-surface-raised hover:text-text"
        }`}
      >
        {item.label}
      </Link>
    );
  });
}

export function SiteSidebar() {
  return (
    <aside className="hidden w-60 shrink-0 flex-col gap-1 border-r border-border bg-surface p-4 md:flex">
      <p className="mb-4 px-3 text-lg font-semibold tracking-tight">
        <span aria-hidden="true">♠ </span>Company Poker Club
      </p>
      <nav className="flex flex-col gap-1" aria-label="Main">
        <NavLinks />
      </nav>
    </aside>
  );
}

export function SiteMobileNav() {
  return (
    <div className="border-b border-border bg-surface px-3 py-2 md:hidden">
      <p className="px-3 pb-2 text-base font-semibold tracking-tight">
        <span aria-hidden="true">♠ </span>Company Poker Club
      </p>
      <nav
        className="flex gap-1 overflow-x-auto"
        aria-label="Main"
      >
        <NavLinks />
      </nav>
    </div>
  );
}
