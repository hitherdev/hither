import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";

import migrations from "./call-migrations";

export function callDatabase(storage: DurableObjectStorage) {
  return drizzle(storage);
}

export function migrateCalls(storage: DurableObjectStorage): void {
  migrate(callDatabase(storage), migrations);
}
