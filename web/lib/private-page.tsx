import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";

import { randomToken } from "../../src/server/http";
import { ConnectionShell } from "../components/connection-setup";

import styles from "../styles.css?url";

interface PageOptions {
  title: string;
  content: ReactNode;
  status?: number;
  headers?: HeadersInit;
  callback?: string;
  turnstile?: boolean;
  script?: string;
}
export async function privatePage(options: PageOptions): Promise<Response> {
  const nonce = randomToken();
  const headers = new Headers(options.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "same-origin");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-Robots-Tag", "noindex");
  headers.set("Content-Security-Policy", pagePolicy(nonce, options));
  const stream = await renderToReadableStream(
    <html lang="en" data-console-theme="dark">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="same-origin" />
        <title>{`${options.title} · Hither`}</title>
        <link rel="stylesheet" href={styles} />
      </head>
      <body>
        <ConnectionShell>{options.content}</ConnectionShell>
        {options.turnstile && (
          <script
            nonce={nonce}
            src="https://challenges.cloudflare.com/turnstile/v0/api.js"
            async
            defer
          />
        )}
        {options.script && <script nonce={nonce}>{options.script}</script>}
      </body>
    </html>
  );
  return new Response(stream, { status: options.status ?? 200, headers });
}
function pagePolicy(nonce: string, options: PageOptions): string {
  const challenge = options.turnstile
    ? " https://challenges.cloudflare.com"
    : "";
  const callback = options.callback
    ? ` ${new URL(options.callback).origin}`
    : "";
  return `default-src 'none'; script-src 'nonce-${nonce}'${challenge}; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'${challenge}; frame-src ${options.turnstile ? "https://challenges.cloudflare.com" : "'none'"}; form-action 'self'${callback}; frame-ancestors 'none'; base-uri 'none'; object-src 'none'`;
}
