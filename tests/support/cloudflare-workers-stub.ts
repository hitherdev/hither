export class DurableObject {
  ctx: unknown;
  env: unknown;

  constructor(ctx: unknown, env: unknown) {
    this.ctx = ctx;
    this.env = env;
  }
}

export function waitUntil(promise: Promise<unknown>) {
  const tasks = (globalThis as { __analyticsTasks?: Promise<unknown>[] })
    .__analyticsTasks;
  tasks?.push(promise);
}
