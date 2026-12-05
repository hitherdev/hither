export function escapeEmailHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export const emailIgnoreLine =
  "Didn't ask for this? You can ignore this email.";

export function emailLayout({
  heading,
  contentHtml,
  expiry,
}: {
  heading: string;
  // Markup from the caller, with its dynamic values already escaped.
  contentHtml: string;
  expiry: string;
}) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>${escapeEmailHtml(heading)} · Hither</title>
  <style>
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    @media (prefers-color-scheme: dark) {
      .email-background { background-color: #1D231C !important; }
      .email-card { background-color: #293127 !important; color: #F2EDDD !important; border-color: #586350 !important; }
      .email-wordmark, .email-link { color: #B8D5AF !important; }
      .email-code { background-color: #3B4937 !important; border-color: #697960 !important; color: #F2EDDD !important; }
      .email-muted { color: #D4C7A7 !important; }
    }
  </style>
</head>
<body class="email-background" style="margin:0;background-color:#F2EDDD;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
    <tr><td align="center" style="padding:32px 12px;">
      <!--[if mso]><table role="presentation" width="520" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;">
        <tr><td class="email-card" style="padding:32px 24px;background-color:#FFFCF3;color:#30382B;border:1px solid #D4C7A7;border-radius:16px;font-family:Arial,sans-serif;font-size:16px;line-height:1.5;">
          <p class="email-wordmark" style="margin:0 0 18px;color:#426B4A;font-family:Georgia,serif;font-size:24px;font-weight:bold;">Hither</p>
          <h1 style="margin:0 0 18px;font-family:Georgia,serif;font-weight:normal;font-size:32px;line-height:1.2;">${escapeEmailHtml(heading)}</h1>
          ${contentHtml}
          <p style="margin:20px 0 0;">${escapeEmailHtml(expiry)}</p>
          <p class="email-muted" style="margin:22px 0 0;color:#4F584A;font-size:14px;">${escapeEmailHtml(emailIgnoreLine)}</p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`;
}
