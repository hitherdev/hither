import { definePlugin } from "@oxlint/plugins";

import noEmDashCopy from "./rules/no-em-dash-copy.ts";
import noHonoRouteOutsideRouter from "./rules/no-hono-route-outside-router.ts";
import noLowValueComments from "./rules/no-low-value-comments.ts";
import noPollingLoopInTests from "./rules/no-polling-loop-in-tests.ts";
import noRealTimeWaitInTests from "./rules/no-real-time-wait-in-tests.ts";
import noTestTimeoutOrUnreasonedSkip from "./rules/no-test-timeout-or-unreasoned-skip.ts";
import noUnreasonedStateSync from "./rules/no-unreasoned-state-sync.ts";
import requireSuppressionReason from "./rules/require-suppression-reason.ts";
import singleStatusWriter from "./rules/single-status-writer.ts";

export default definePlugin({
  meta: { name: "hither" },
  rules: {
    "no-em-dash-copy": noEmDashCopy,
    "no-hono-route-outside-router": noHonoRouteOutsideRouter,
    "no-low-value-comments": noLowValueComments,
    "no-polling-loop-in-tests": noPollingLoopInTests,
    "no-real-time-wait-in-tests": noRealTimeWaitInTests,
    "no-test-timeout-or-unreasoned-skip": noTestTimeoutOrUnreasonedSkip,
    "no-unreasoned-state-sync": noUnreasonedStateSync,
    "require-suppression-reason": requireSuppressionReason,
    "single-status-writer": singleStatusWriter,
  },
});
