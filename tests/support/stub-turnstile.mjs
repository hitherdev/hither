import { siteverifyResponse } from "./turnstile.mjs";

const outgoing = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  return url === "https://challenges.cloudflare.com/turnstile/v0/siteverify"
    ? await siteverifyResponse(input, init)
    : await outgoing(input, init);
};
