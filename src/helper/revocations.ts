import type { AccessPolicy } from "../shared/protocol";

const revocations = new Map<string, number>();
let deviceRevokedBefore = 0;

export function recordRevocation(
  authority: string | undefined,
  before: number
): void {
  if (authority === undefined) {
    deviceRevokedBefore = Math.max(deviceRevokedBefore, before);
  } else {
    revocations.set(
      authority,
      Math.max(before, revocations.get(authority) ?? 0)
    );
  }
  pruneRevocations();
}

export function pruneRevocations(): void {
  const oldest = Date.now() - 5 * 60_000;
  for (const [authority, at] of revocations) {
    if (at < oldest) {
      revocations.delete(authority);
    }
  }
  while (revocations.size > 1024) {
    const key = revocations.keys().next().value!;
    deviceRevokedBefore = Math.max(deviceRevokedBefore, revocations.get(key)!);
    revocations.delete(key);
  }
}

export function checkPolicyFresh(policy: AccessPolicy): void {
  const cutoff = Math.max(
    deviceRevokedBefore,
    revocations.get(policy.authority) ?? 0
  );
  if (cutoff && (policy.checkedAt ?? 0) <= cutoff) {
    throw new Error("connection_policy_changed");
  }
}
