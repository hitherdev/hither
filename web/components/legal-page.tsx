import type { ReactNode } from "react";

import { SiteFooter, SiteHeader, proseLink, sitePage } from "./site-chrome";

const supportEmail = "support@hither.dev";
const legalUpdated = "25 November 2026";

export const legalList = "list-disc space-y-1.5 pl-5";
export const legalCode = "bg-muted rounded px-1.5 py-0.5 font-mono text-sm";

export function LegalPage({
  title,
  intro,
  children,
}: {
  title: string;
  intro: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={sitePage}>
      <SiteHeader />
      <main className="mx-auto max-w-3xl px-6 py-12 sm:py-16">
        <h1>{title}</h1>
        <p className="text-muted-foreground mt-2 text-sm">
          Last updated {legalUpdated}
        </p>
        <div className="mt-6 space-y-6 text-base leading-relaxed">
          <div className="space-y-3">{intro}</div>
          {children}
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}

export function LegalSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="space-y-3">
      <h2 className="pt-2">{title}</h2>
      {children}
    </section>
  );
}

export function SupportEmail() {
  return (
    <a className={proseLink} href={`mailto:${supportEmail}`}>
      {supportEmail}
    </a>
  );
}
