type ObjectValue = Record<string, unknown>;
export function object(value: unknown): ObjectValue {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ObjectValue)
    : {};
}
function send(payload: ObjectValue) {
  window.parent.postMessage({ jsonrpc: "2.0", ...payload }, "*");
}
export function bridge(receive: (method: string, params: ObjectValue) => void) {
  let sequence = 0;
  let disposed = false;
  const requests = new Map<
    number,
    {
      resolve: (value: ObjectValue) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  function notify(method: string, params: ObjectValue = {}) {
    if (!disposed) {
      send({ method, params });
    }
  }
  async function request(
    method: string,
    params: ObjectValue
  ): Promise<ObjectValue> {
    if (disposed) {
      throw new Error("This card is closed.");
    }
    return await new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        requests.delete(id);
        reject(new Error("The host did not respond."));
      }, 20_000);
      requests.set(id, { resolve, reject, timer });
      send({ id, method, params });
    });
  }
  function dispose() {
    disposed = true;
    window.removeEventListener("message", message);
    observer.disconnect();
    for (const pending of requests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("This card is closed."));
    }
    requests.clear();
  }
  function message(event: MessageEvent<unknown>) {
    if (event.source !== window.parent) {
      return;
    }
    const data = object(event.data);
    if (data.jsonrpc !== "2.0") {
      return;
    }
    if (typeof data.method === "string") {
      if (data.method === "ui/resource-teardown") {
        send({ id: data.id, result: {} });
        receive("ui/resource-teardown", {});
        dispose();
        return;
      }
      receive(data.method, object(data.params));
      return;
    }
    if (typeof data.id !== "number") {
      return;
    }
    const pending = requests.get(data.id);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    requests.delete(data.id);
    if (data.error) {
      pending.reject(new Error("The host could not complete this request."));
      return;
    }
    pending.resolve(object(data.result));
  }
  // The root's scrollHeight never drops below the frame the host gave us, so
  // reporting it lets a card grow but never shrink. Measure the content at
  // max-content height instead.
  function reportSize() {
    const root = document.documentElement;
    const previous = root.style.height;
    root.style.height = "max-content";
    const { width, height } = root.getBoundingClientRect();
    root.style.height = previous;
    notify("ui/notifications/size-changed", {
      width: Math.ceil(width),
      height: Math.ceil(height),
    });
  }
  const observer = new ResizeObserver(reportSize);
  window.addEventListener("message", message);
  observer.observe(document.body);
  window.addEventListener("pagehide", dispose, { once: true });
  async function initialize() {
    const result = await request("ui/initialize", {
      protocolVersion: "2026-07-28",
      appInfo: { name: "Hither cards", version: "1.0.0" },
      appCapabilities: {},
    });
    receive(
      "ui/notifications/host-context-changed",
      object(result.hostContext)
    );
    notify("ui/notifications/initialized");
    // Hosts may ignore sizes sent before the handshake.
    reportSize();
  }
  return { request, initialize };
}
