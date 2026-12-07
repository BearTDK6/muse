"use client";

import { Suspense } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * App shell navigation (PRD §5.2). Font weight 500 for navigation (§5.1).
 * Renders as a sidebar on desktop and a top bar on mobile.
 *
 * `usePathname()` reads URL data that is not available while a route
 * with dynamic params prerenders (Next.js 16 `cacheComponents`), so
 * `NavLinks` is wrapped in `<Suspense>`: the static shell renders the
 * links without an active highlight, and the active state streams in
 * at runtime. See `messages/blocking-prerender-client-hook.md` in the
 * installed Next.js docs.
 */
const NAV_ITEMS = [
  { href: "/", label: "Dashboard" },
  { href: "/tournaments", label: "Tournaments" },
  { href: "/game-room", label: "Game Room" },
  { href: "/blackjack", label: "Blackjack" },
  { href: "/tet", label: "Tết 2027" },
  { href: "/leaderboard", label: "Leaderboard" },
  { href: "/admin", label: "Admin" },
  { href: "/profile", label: "Profile" },
] as const;

function NavLink({
  href,
  label,
  active,
}: Readonly<{ href: string; label: string; active: boolean }>) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`rounded-md px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
        active
          ? "bg-primary text-white"
          : "text-text-muted hover:bg-surface-raised hover:text-text"
      }`}
    >
      {label}
    </Link>
  );
}

function NavLinks() {
  const pathname = usePathname();

  return NAV_ITEMS.map((item) => {
    const active =
      item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
    return <NavLink key={item.href} href={item.href} label={item.label} active={active} />;
  });
}

/** Static-shell fallback: the same links, with no active highlight yet. */
function NavLinksFallback() {
  return NAV_ITEMS.map((item) => (
    <NavLink key={item.href} href={item.href} label={item.label} active={false} />
  ));
}

function SuspendedNavLinks() {
  return (
    <Suspense fallback={<NavLinksFallback />}>
      <NavLinks />
    </Suspense>
  );
}

export function SiteSidebar() {
  return (
    <aside className="hidden w-60 shrink-0 flex-col gap-1 border-r border-border bg-surface p-4 md:flex">
      <p className="mb-4 px-3 text-lg font-semibold tracking-tight">
        <span aria-hidden="true">♠ </span>Company Poker Club
      </p>
      <nav className="flex flex-col gap-1" aria-label="Main">
        <SuspendedNavLinks />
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
        <SuspendedNavLinks />
      </nav>
    </div>
  );
}
