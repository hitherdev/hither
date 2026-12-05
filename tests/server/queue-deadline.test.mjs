import assert from "node:assert/strict";

import { test } from "vite-plus/test";

import { waitDeadline } from "../../src/server/jobs/deadline.ts";

test("queue deadline", () => {
  const now = Date.parse("2026-10-31T09:00:00Z");
  const hour = 3_600_000;
  const rejects = (input, code) => {
    assert.throws(() => waitDeadline(input, now), { message: code });
  };

  assert.equal(waitDeadline({}, now), now + hour / 2, "defaults to 30 minutes");
  assert.equal(
    waitDeadline({ expiresInSeconds: 43_200 }, now),
    now + 12 * hour
  );
  assert.equal(waitDeadline({ waitUntil: "3 hours" }, now), now + 3 * hour);
  assert.equal(waitDeadline({ waitUntil: "in 90m" }, now), now + 1.5 * hour);
  assert.equal(
    waitDeadline({ waitUntil: "2 hours and 30 minutes" }, now),
    now + 2.5 * hour
  );
  assert.equal(
    waitDeadline({ waitUntil: "3:30pm", timeZone: "Asia/Kolkata" }, now),
    Date.parse("2026-10-31T10:00:00Z"),
    "clock times use the given zone"
  );
  assert.equal(
    waitDeadline({ waitUntil: "2am", timeZone: "Asia/Kolkata" }, now),
    Date.parse("2026-10-31T20:30:00Z"),
    "a passed clock time means tomorrow"
  );
  assert.equal(
    waitDeadline({ waitUntil: "2026-10-31T12:00:00Z" }, now),
    Date.parse("2026-10-31T12:00:00Z")
  );
  rejects({ waitUntil: "13 hours" }, "wait_outside_12_hours");
  rejects({ waitUntil: "8am" }, "wait_outside_12_hours");
  rejects({ waitUntil: "30 seconds" }, "unreadable_wait_until");
  rejects({ waitUntil: "tomorrowish" }, "unreadable_wait_until");
  rejects({ waitUntil: "3pm", timeZone: "Mars/Base" }, "unknown_time_zone");
  rejects(
    { waitUntil: "1 hour", expiresInSeconds: 600 },
    "choose_expires_in_or_wait_until"
  );
  console.log("queue deadline tests passed");
});
