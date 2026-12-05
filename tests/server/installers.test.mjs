import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test } from "vite-plus/test";

import { installerResponse } from "../../src/server/installers.ts";

test("installers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hither-installers-"));
  try {
    for (const origin of [
      "https://first.fixture.test",
      "http://localhost:8840",
      "http://[::1]:8840",
    ]) {
      for (const name of ["install.sh", "install.ps1"]) {
        const template = await readFile(`public/${name}`, "utf-8");
        assert.equal(
          template.split("__HITHER_INSTALL_ORIGIN__").length,
          2,
          "installer has one origin placeholder"
        );
        const response = await installerResponse(
          new Request(`${origin}/${name}`, {
            headers: {
              Host: "attacker.test",
              "X-Forwarded-Host": "attacker.test",
              "If-None-Match": '"stale"',
            },
          }),
          {
            ASSETS: {
              fetch: () =>
                new Response(template, {
                  headers: {
                    ETag: '"template"',
                    "Cache-Control": "public, max-age=3600",
                  },
                }),
            },
          }
        );
        const script = await response.text();
        assert.ok(
          script.includes(`'${origin}'`),
          "request URL supplies the origin, ignoring untrusted headers"
        );
        assert.ok(
          !script.includes("__HITHER_INSTALL_ORIGIN__"),
          "served installer has no unresolved placeholder"
        );
        assert.equal(
          response.headers.get("Cache-Control"),
          "no-store",
          "host-specific scripts cannot be cached"
        );
        assert.equal(
          response.headers.get("ETag"),
          null,
          "template validators do not describe substituted scripts"
        );
        if (name === "install.sh") {
          execFileSync("bash", ["-n"], { input: script });
          assert.match(
            script,
            /if \[ -f "\$\{state_dir\}\/device\.json" \]; then "\$launcher" service install; fi/,
            "a paired computer gets its helper service started, or the agent sees it offline"
          );
          for (const code of ["abc", "ABC;echo", "ABC\n", "$(id)"]) {
            assert.throws(
              () =>
                execFileSync("bash", ["-s", "--", code], {
                  input: script,
                  env: { PATH: process.env.PATH, HOME: directory },
                  stdio: ["pipe", "pipe", "pipe"],
                }),
              /Invalid setup code/,
              "invalid codes are refused before downloads or state changes"
            );
          }
        }
      }
    }
    await assert.rejects(
      async () =>
        await installerResponse(
          new Request("https://bad$host.test/install.sh"),
          {}
        ),
      /invalid_installer_origin/,
      "shell metacharacters in URL origins cannot enter executable scripts"
    );
    console.log(
      "PASS: installers start the helper service for a paired computer, bind the request URL origin, ignore host headers, discard template cache validators and reject unsafe origins and codes"
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
