export function readGuestSetupKey(): string {
  return new URLSearchParams(window.location.hash.slice(1)).get("key") ?? "";
}
