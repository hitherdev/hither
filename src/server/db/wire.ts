/** Contract dates stay numeric even when Drizzle returns Date objects. */
export function epochMs(value: Date | number): number;
export function epochMs(value: Date | number | null): number | null;
export function epochMs(value: Date | number | null): number | null {
  return value instanceof Date ? value.getTime() : value;
}

export function sqlDate(value: Date | number | null): string | null {
  const ms = epochMs(value);
  return ms === null
    ? null
    : new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}
