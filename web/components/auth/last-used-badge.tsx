import { useLastLoginMethod } from "@better-auth-ui/react";

import { Badge } from "../ui/badge";

export function LastUsedBadge({
  method,
}: {
  method: "email" | "email-otp" | "google";
}) {
  const { method: lastLoginMethod, localization } = useLastLoginMethod();
  if (method !== lastLoginMethod) {
    return null;
  }

  return <Badge variant="secondary">{localization.lastUsed}</Badge>;
}
