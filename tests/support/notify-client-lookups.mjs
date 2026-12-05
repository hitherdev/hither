// Sends the test's outbound service a notice each time a request finishes
// reading an oauthClient row. The notice isn't awaited, so the request goes
// straight on to CIMD resolution before the test can react.
export const clientLookupNotice = "https://client-lookup.test/";

const targets = new WeakMap();

function notifyingStatement(statement, sql) {
  const wrapped = new Proxy(statement, {
    get(target, key) {
      const value = target[key];
      if (typeof value !== "function") {
        return value;
      }
      if (key === "bind") {
        return (...args) => notifyingStatement(target.bind(...args), sql);
      }
      if (["all", "raw", "first", "run"].includes(key)) {
        return async (...args) => {
          const result = await value.apply(target, args);
          if (/^select/i.test(sql) && /"oauthClient"/.test(sql)) {
            fetch(clientLookupNotice).catch(() => null);
          }
          return result;
        };
      }
      return value.bind(target);
    },
  });
  targets.set(wrapped, statement);
  return wrapped;
}

export function notifyClientLookups(db) {
  return new Proxy(db, {
    get(target, key) {
      const value = target[key];
      if (key === "prepare") {
        return (sql) => notifyingStatement(target.prepare(sql), sql);
      }
      if (key === "withSession") {
        return (...args) => notifyClientLookups(target.withSession(...args));
      }
      if (key === "batch") {
        return (statements) =>
          target.batch(statements.map((s) => targets.get(s) ?? s));
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
