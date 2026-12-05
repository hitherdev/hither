import { DrizzleQueryError } from "drizzle-orm/errors";

/** D1 can add another Error around SQLite's diagnostic. Never inspect query text. */
export function isUniqueViolation(error: unknown, table?: string): boolean {
  let cause = error instanceof DrizzleQueryError ? error.cause : error;
  for (let depth = 0; depth < 8 && cause instanceof Error; depth++) {
    if (cause instanceof DrizzleQueryError) {
      ({ cause } = cause);
      continue;
    }
    const match = /(?:^|\b)UNIQUE constraint failed: ([\w]+)\./.exec(
      cause.message
    );
    if (match) {
      return table === undefined || match[1] === table;
    }
    ({ cause } = cause);
  }
  return false;
}
