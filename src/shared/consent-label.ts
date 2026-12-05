// Make control and invisible formatting characters visible on consent surfaces.
export function consentLabel(value: string): string {
  return value.replaceAll(
    // oxlint-disable-next-line no-control-regex -- Control characters are escaped intentionally to make spoofing visible.
    /[\u0000-\u001F\u007F-\u009F\u2028\u2029\p{Cf}]/gu,
    (char) => `\\u${char.codePointAt(0)!.toString(16).padStart(4, "0")}`
  );
}
