import { ApiError } from "../shared/api-error";

/** Use the request URL, as setup URLs do, never Host or forwarded headers. */
export async function installerResponse(request: Request, env: Env) {
  const url = new URL(request.url);
  if (url.pathname !== "/install.sh" && url.pathname !== "/install.ps1") {
    return null;
  }
  // Only URL origins that are also safe inside both scripts' single quotes.
  if (!/^https?:$/.test(url.protocol) || !/^[a-z0-9.:[\]-]+$/i.test(url.host)) {
    throw new ApiError("invalid_installer_origin", 400);
  }
  const asset = await env.ASSETS.fetch(new URL(url.pathname, url));
  if (!asset.ok) {
    return asset;
  }
  const script = (await asset.text()).replace(
    "__HITHER_INSTALL_ORIGIN__",
    url.origin
  );
  return new Response(script, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
