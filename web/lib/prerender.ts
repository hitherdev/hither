/**
 * The build prerenders pages through a local preview server, whose origin is
 * not the one the page is served from. Prerender requests carry this header,
 * so absolute URLs use a placeholder origin, and the Worker writes the
 * request's origin in when it serves the file.
 */
export const prerenderHeader = "X-Hither-Prerender";
export const prerenderOrigin = "https://prerender.hither.invalid";

// A random value per build, defined for the server bundle only.
declare const __HITHER_PRERENDER_TOKEN__: string;

/**
 * True only for the build's own prerender requests. Anyone can send the
 * header, so it must carry this build's token, which never leaves the
 * server bundle.
 */
export function isPrerenderRequest(request: Request) {
  return request.headers.get(prerenderHeader) === __HITHER_PRERENDER_TOKEN__;
}
