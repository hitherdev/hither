import { database } from "./client";

export function connectionRelationsTypecheck(env: Pick<Env, "DB">) {
  return database(env).query.connections.findFirst({
    with: { agent: true, device: true, folders: true },
  });
}
