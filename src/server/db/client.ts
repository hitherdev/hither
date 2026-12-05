import { drizzle } from "drizzle-orm/d1";

import { relations } from "./relations";

export function database(env: Pick<Env, "DB">) {
  return drizzle(env.DB, { relations });
}
