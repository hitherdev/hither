import type { ReactNode } from "react";

import { BrushMark } from "./brand";
import { Button } from "./ui/button";

/** The shared frame of every public page: paper, body type and no sideways scroll. */
export const sitePage =
  "text-foreground bg-paper min-h-screen overflow-x-clip font-sans text-[1rem] leading-[1.6]";

/** Headings and ledes shared by every step on a setup page. */
export const stepTitle = "mb-1.5 font-serif text-[1.5625rem] font-heading";
export const stepText = "text-muted-foreground mb-4";
export const finePrint = "text-muted-foreground mt-3 text-[0.8125rem]";
/** Links inside setup copy are underlined; button links are not. */
export const proseLink = "underline underline-offset-3";
export const setupCard = "bg-card mb-7 rounded-[16px] border p-5.5";

const chrome = "mx-auto flex max-w-[1160px] items-center gap-6 px-7 py-[22px]";

/** A header link; on phones only the sign-in button stays. */
export function SiteNavLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      className="text-muted-foreground hover:text-foreground max-sm:hidden"
    >
      {children}
    </a>
  );
}

function SiteBrand() {
  return (
    <a
      href="/"
      className="font-heading inline-flex items-center gap-2.5 font-serif text-[1.4375rem]"
      aria-label="Hither home"
    >
      <BrushMark />
      <span>Hither</span>
    </a>
  );
}

export function SiteHeader({ children }: { children?: ReactNode }) {
  return (
    <header
      className={`${chrome} max-[900px]:flex-wrap max-sm:px-[18px] max-sm:py-4`}
    >
      <SiteBrand />
      <nav
        aria-label="Main"
        className="ml-auto flex items-center gap-6 text-[0.9375rem]"
      >
        {children ?? (
          <>
            <SiteNavLink href="/">Home</SiteNavLink>
            <SiteNavLink href="/docs">Docs</SiteNavLink>
            <SiteNavLink href="/docs/security">Security</SiteNavLink>
            <Button
              asChild
              variant="outline"
              className="h-auto rounded-md px-4 py-[7px] text-[0.9375rem] font-normal"
            >
              <a href="/dashboard">Log in</a>
            </Button>
          </>
        )}
      </nav>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer
      className={`${chrome} text-muted-foreground mt-14 flex-wrap border-t pt-8 pb-12 text-[0.875rem]`}
    >
      <SiteBrand />
      <p>Your devices here, for your AI agents everywhere.</p>
      <nav
        aria-label="Footer"
        className="ml-auto flex flex-wrap items-center gap-x-6 gap-y-2 text-[0.9375rem]"
      >
        <a className="hover:text-foreground" href="/docs">
          Help
        </a>
        <a className="hover:text-foreground" href="/docs/security">
          Security
        </a>
        <a className="hover:text-foreground" href="/docs/apps">
          Setup guides
        </a>
        <a className="hover:text-foreground" href="/skill.md">
          Agent instructions
        </a>
        <a className="hover:text-foreground" href="/support">
          Support
        </a>
        <a className="hover:text-foreground" href="/privacy">
          Privacy
        </a>
        <a className="hover:text-foreground" href="/terms">
          Terms
        </a>
      </nav>
    </footer>
  );
}
