import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { rolldown } from "rolldown";

const directory = await mkdtemp(join(tmpdir(), "hither-oauth-providers-"));
try {
  const outfile = join(directory, "client.mjs");
  {
    const bundle = await rolldown({
      input: ["src/server/oauth/client.ts"],
      platform: "node",
    });
    try {
      await bundle.write({
        format: "es",
        file: outfile,
        codeSplitting: false,
      });
    } finally {
      await bundle.close();
    }
  }
  const { metadataTransport } = await import(pathToFileURL(outfile).href);
  // The same transport Better Auth's CIMD plugin calls in production.
  const fetchMetadata = metadataTransport("https://hither.dev");
  // Additional providers can be supplied as public CIMD URLs, without credentials.
  const providers = process.argv.slice(2);
  if (providers.length === 0) {
    providers.push("https://claude.ai/oauth/mcp-oauth-client-metadata");
  }
  for (const provider of providers) {
    await fetchMetadata(provider);
    console.log(`PASS: OAuth metadata compatible for ${provider}`);
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
