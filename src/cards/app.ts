import { bridge, object } from "./bridge";

const $ = (id: string) => document.querySelector<HTMLElement>(`#${id}`)!;
const string = (value: unknown) => (typeof value === "string" ? value : "");
const number = (value: unknown) => (typeof value === "number" ? value : 0);
const text = (id: string, value: string) => {
  $(id).textContent = value;
};
let data: Record<string, unknown> = {};
let input: Record<string, unknown> = {};
let busy = false;
let stopped = false;
let visible = false;
let emailSent = false;
let finishedAt = 0;
const started = Date.now();
let polledAt = started;
const icons: Record<string, string> = {
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v6h6M8 13h8M8 17h8"/>',
  download:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M12 3v12m-5-5 5 5 5-5"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10"/>',
  mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m2 7 10 6L22 7"/>',
  laptop: '<path d="M4 16V5h16v11M2 20h20l-2-4H4Z"/>',
  check: '<path d="m5 12 4 4L20 5"/>',
  "circle-x": '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6m0-6 6 6"/>',
  "circle-slash":
    '<circle cx="12" cy="12" r="10"/><path d="m4.93 4.93 14.14 14.14"/>',
  loader: '<path d="M21 12a9 9 0 1 1-6.22-8.56"/>',
  hand: '<path d="M6 14V6a2 2 0 0 1 4 0v5-7a2 2 0 0 1 4 0v7-5a2 2 0 0 1 4 0v6-3a2 2 0 0 1 4 0v6a8 8 0 0 1-8 8h-2c-3 0-4-1-6-3l-3-3a2 2 0 0 1 3-3l3 3"/>',
};
function icon(name: string) {
  return `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${icons[name] ?? icons.file}</svg>`;
}
function seconds() {
  const expiry = number(data.downloadExpiresAt ?? data.expiresAt);
  return expiry ? Math.max(0, Math.ceil((expiry - Date.now()) / 1000)) : 0;
}
function duration(value: number) {
  return `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
}
function size(value: unknown) {
  const bytes = number(value);
  const unit = bytes >= 1024 * 1024 ? "MB" : "KB";
  return `${Math.max(1, Math.round(bytes / (unit === "MB" ? 1024 * 1024 : 1024)))} ${unit}`;
}
function status() {
  return string(data.status) || "pending";
}
function kind() {
  if (data.jobId) {
    return "pending";
  }
  if (data.downloadUrl) {
    return "download";
  }
  if (Array.isArray(data.devices)) {
    return "computers";
  }
  return data.transferId ? "transfer" : document.body.dataset.card!;
}
function done() {
  return [
    "completed",
    "cancelled",
    "failed",
    "expired",
    "outcome_unknown",
  ].includes(status());
}
function computer() {
  return string(data.deviceName ?? data.computerName) || "the computer";
}
function primary(label: string, image: string) {
  $("primary").innerHTML = icon(image);
  const span = document.createElement("span");
  span.textContent = label;
  $("primary").appendChild(span);
  $("primary").hidden = false;
}
function tile(image: string) {
  $("glyph").dataset.icon = image;
  $("glyph").innerHTML = icon(image);
  $("glyph").hidden = false;
  $("glyph").classList.toggle("spin", image === "loader");
}
function fileType() {
  const name = string(data.filename ?? data.name ?? data.path ?? input.path);
  const extension = name.split(".").at(-1)?.toUpperCase();
  if (extension && extension.length <= 5) {
    return extension;
  }
  return string(data.mimeType).split("/").at(-1)?.toUpperCase() || "File";
}
function assistant() {
  return string(data.agentName ?? data.clientName) || "your assistant";
}
function download() {
  const path = string(data.path ?? input.path);
  const name =
    string(data.filename ?? data.name) || path.split("/").at(-1) || "Download";
  if (!seconds()) {
    expiredDownload(name);
    return;
  }
  text("title", name);
  tile("file");
  text(
    "detail",
    [fileType(), size(data.size), data.deviceName ? `from ${computer()}` : ""]
      .filter(Boolean)
      .join(" · ")
  );
  text("link", string(data.downloadUrl));
  $("linkrow").hidden = false;
  text("foot", path.slice(0, path.lastIndexOf("/")));
  text("clock", `Works for ${duration(seconds())}`);
  primary("Download", "download");
}
function expiredDownload(name: string) {
  tile("clock");
  text("title", "This download has expired");
  text("detail", `${name} · ask ${assistant()} to fetch it again`);
  $("footer").hidden = true;
  $("again").hidden = false;
}
const reasons: Record<string, string> = {
  cancelled: "This connection was cancelled.",
  denied: "Access was declined on the computer.",
  revoked: "Access was revoked on the computer.",
  expired: "This connection expired. Ask for a new setup link.",
  computer_removed: "This computer was removed.",
};
function files(scope: unknown) {
  return !!scope && scope !== "off";
}
function permissionLabels() {
  const panel = object(data.permissions ?? input.permissions);
  const labels = [];
  if (files(panel.read) || files(panel.write)) {
    labels.push("Files");
  }
  if (panel.terminal && panel.terminal !== "off") {
    labels.push(terminalLabel(panel.terminal));
  }
  if (panel.browser) {
    labels.push("Browser");
  }
  if (panel.mcp) {
    labels.push("MCP servers");
  }
  if (panel.desktop) {
    labels.push("Desktop");
  }
  return labels;
}
function activeConnection() {
  tile("laptop");
  text("title", `Connected to ${computer()}`);
  const expiry = data.temporary ? until(data.expiresAt) : "until you revoke it";
  const online = data.online !== false;
  $("detail").replaceChildren();
  const state = document.createElement("span");
  state.className = online ? "ok" : "offline";
  state.textContent = online ? "● Online" : "● Offline";
  $("detail").appendChild(state);
  $("detail").appendChild(document.createTextNode(` · ${expiry}`));
  $("chips").replaceChildren();
  for (const label of permissionLabels()) {
    const chip = document.createElement("span");
    chip.textContent = label;
    $("chips").appendChild(chip);
  }
  $("chips").hidden = false;
  $("footer").hidden = true;
}
function connect() {
  if (status() === "active") {
    activeConnection();
    return;
  }
  if (status() === "ended" || (number(data.expiresAt) > 0 && !seconds())) {
    text("title", "Connection ended");
    text(
      "detail",
      reasons[string(data.endedReason) || "expired"] ||
        "This connection has ended."
    );
    $("footer").hidden = true;
    return;
  }
  pendingConnection();
}
function pendingConnection() {
  const agent = assistant();
  text("title", `Let ${agent} use your computer`);
  text(
    "detail",
    "Open this on the computer, or send it there. You'll approve everything on that computer before anything runs."
  );
  text("link", string(data.setupUrl));
  $("linkrow").hidden = false;
  text("code", string(data.code));
  const email = object(data.email);
  const recipient = string(email.defaultRecipient);
  if (recipient) {
    primary("Email me this link", "mail");
    const [local = "", domain = ""] = recipient.split("@");
    $("recipient").innerHTML = emailSent ? icon("check") : "";
    $("recipient").appendChild(
      document.createTextNode(
        `${emailSent ? "Sent to" : "Goes to"} ${local.slice(0, 1)}••••@${domain}`
      )
    );
    ($("primary") as HTMLButtonElement).disabled = emailSent;
  }
  text(
    "foot",
    permissionLabels().length
      ? `Asking for ${permissionLabels().join(", ")}`
      : "Choose access on the computer"
  );
  text("clock", `Expires in ${duration(seconds())}`);
}
function summary() {
  const reply = object(data.reply);
  const result = object(reply.result ?? data.result);
  if (typeof result.exitCode === "number") {
    return `Exit ${result.exitCode}`;
  }
  const bytes = result.bytes ?? result.size ?? result.scannedBytes;
  if (typeof bytes === "number") {
    return size(bytes);
  }
  return errorSummary(reply, result);
}
function errorSummary(
  reply: Record<string, unknown>,
  result: Record<string, unknown>
) {
  return (
    string(data.error ?? reply.error ?? result.error).replaceAll("_", " ") ||
    (status() === "cancelled"
      ? "The work was cancelled."
      : "The work has finished.")
  );
}
const operationFamilies: Record<string, string> = {
  shell: "Terminal",
  browser: "Browser",
  desktop: "Desktop",
  mcp: "MCP servers",
  files: "Files",
};
function operationFamily() {
  const operation = string(data.operation);
  const separator = operation.indexOf(".");
  const prefix = operation.slice(0, separator);
  return separator > 0 && Object.hasOwn(operationFamilies, prefix)
    ? operationFamilies[prefix]
    : undefined;
}
function terminalLabel(mode: unknown) {
  if (mode === "full") {
    return "Terminal (full access)";
  }
  return mode === "sandboxed" ? "Terminal (sandboxed)" : "Terminal";
}
function workKind() {
  const family = operationFamily();
  return family === "Terminal"
    ? terminalLabel(object(data.permissions).terminal)
    : (family ?? "Work");
}
function elapsed() {
  return duration(
    Math.max(
      0,
      ((finishedAt || Date.now()) - (number(data.submittedAt) || started)) /
        1000
    )
  );
}
function command() {
  const supplied = string(data.command) || string(input.command);
  if (supplied) {
    return supplied;
  }
  const operation = string(data.operation);
  const family = operationFamily();
  if (!family) {
    return operation || "Work";
  }
  const verb = operation.slice(operation.indexOf(".") + 1);
  return verb ? `${family} ${verb}` : family;
}
function finishedWork() {
  tile(
    status() === "completed"
      ? "check"
      : status() === "cancelled"
        ? "circle-slash"
        : "circle-x"
  );
  const titles: Record<string, string> = {
    completed: `Finished on ${computer()}`,
    cancelled: "Cancelled",
    expired: "Expired",
    outcome_unknown: "Outcome unknown",
  };
  text("title", titles[status()] || `Failed on ${computer()}`);
  text("detail", command());
  $("detail").classList.add("mono");
  text("foot", `Took ${elapsed()}`);
  text("clock", summary());
}
function waitingWork(progress: Record<string, unknown>) {
  const path = string(progress.path ?? data.path);
  text(
    "detail",
    `macOS is asking whether Hither can open ${path}. Click Allow on the computer and the work carries on.`
  );
  text("foot", path ? `Reading ${path}` : command());
  text("clock", `Waiting ${elapsed()}`);
}
const jobViews: Record<string, string> = {
  queued: "queued",
  running: "running",
  waiting_on_person: "waiting",
  completed: "finished",
  cancelled: "finished",
  expired: "finished",
  failed: "finished",
  outcome_unknown: "finished",
};
function pending() {
  const progress = object(data.progress);
  const view = jobViews[status()] ?? "unknown";
  document.body.dataset.jobView = view;
  const waiting = view === "waiting";
  if (view === "finished") {
    finishedWork();
    return;
  }
  if (view === "queued" || view === "unknown") {
    tile("clock");
    text(
      "title",
      view === "queued"
        ? `Waiting for ${computer()} to come online`
        : `Work status on ${computer()}`
    );
    text("detail", command());
    text("foot", workKind());
    text(
      "clock",
      view === "queued" ? `Waits to start ${until(data.expiresAt)}` : status()
    );
    $("cancel").hidden = view !== "queued";
    return;
  }
  tile(waiting ? "hand" : "loader");
  text("title", `${waiting ? "Waiting for you" : "Running"} on ${computer()}`);
  text("foot", workKind());
  text("clock", `${elapsed()} so far`);
  if (waiting) {
    waitingWork(progress);
  } else {
    text("detail", command());
    $("detail").classList.add("mono");
  }
  $("bar").hidden = waiting;
  $("cancel").hidden = false;
}
function until(value: unknown) {
  return number(value)
    ? `until ${new Date(number(value)).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
      })}`
    : "lasting";
}
function computers() {
  const list = Array.isArray(data.devices) ? data.devices.map(object) : [];
  tile("laptop");
  const count = `${list.length} computer${list.length === 1 ? "" : "s"}`;
  text("title", list.length ? count : "No computers yet");
  text(
    "detail",
    list.length
      ? `${list.filter((device) => device.online === true).length} online`
      : `Ask ${assistant()} to connect one.`
  );
  $("list").replaceChildren();
  for (const device of list) {
    const row = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = string(device.name) || "Computer";
    const state = document.createElement("span");
    state.className = device.online === true ? "meta ok" : "meta";
    state.textContent = `● ${device.online === true ? "Online" : "Offline"} · ${until(device.access_expires_at)}`;
    row.appendChild(name);
    row.appendChild(state);
    $("list").appendChild(row);
  }
  $("list").hidden = !list.length;
  $("footer").hidden = true;
}
const transferTitles: Record<string, string> = {
  delivering: "Delivering to the computer",
  completed: "Transfer finished",
  cancelled: "Transfer cancelled",
  failed: "Transfer failed",
  expired: "Transfer expired",
};
function transferProgress() {
  const total = number(data.size);
  const sent = number(data.uploadedBytes);
  $("bar").classList.toggle("known", total > 0);
  ($("bar").firstElementChild as HTMLElement).style.width = total
    ? `${Math.min(100, Math.round((sent / total) * 100))}%`
    : "";
  return total ? `${size(sent)} of ${size(total)}` : "";
}
function transferTitle(uploading: boolean) {
  return (
    transferTitles[status()] ??
    (uploading ? "Waiting for the upload" : "Preparing the transfer")
  );
}
function queuedTransfer() {
  tile("clock");
  const offline = data.waitingFor === "computer_offline";
  const position = number(data.queuePosition);
  text(
    "title",
    offline
      ? `Waiting for ${computer()} to come online`
      : "Waiting for a free transfer slot"
  );
  text(
    "detail",
    offline || position <= 1
      ? "Starts by itself"
      : `Starts by itself, ${position - 1} ahead`
  );
  text("foot", "Transfer");
  text("clock", `Waits ${until(data.expiresAt)}`);
  $("cancel").hidden = false;
}
function transfer() {
  if (status() === "queued") {
    queuedTransfer();
    return;
  }
  const uploading = status() === "uploading" && Boolean(data.uploadUrl);
  tile(done() ? (status() === "completed" ? "check" : "circle-x") : "loader");
  text("title", transferTitle(uploading));
  const detail = string(data.error).replaceAll("_", " ") || transferProgress();
  text("detail", detail || (uploading ? "" : "Copying from the computer"));
  text("foot", "Transfer");
  text("clock", done() ? "" : `Expires in ${duration(seconds())}`);
  $("bar").hidden = done();
  $("cancel").hidden = done();
}
function render() {
  $("card").hidden =
    !data.jobId &&
    !data.downloadUrl &&
    !data.connectionId &&
    !data.transferId &&
    !Array.isArray(data.devices);
  for (const id of [
    "glyph",
    "primary",
    "list",
    "linkrow",
    "again",
    "cancel",
    "bar",
    "chips",
  ]) {
    $(id).hidden = true;
  }
  ($("primary") as HTMLButtonElement).disabled = false;
  $("bar").classList.remove("known");
  ($("bar").firstElementChild as HTMLElement).style.width = "";
  $("footer").hidden = false;
  $("detail").classList.remove("mono");
  text("code", "");
  text("recipient", "");
  const views: Record<string, () => void> = {
    download,
    connect,
    computers,
    transfer,
  };
  (views[kind()] ?? pending)();
}
function decode(result: Record<string, unknown>) {
  if (result.structuredContent) {
    return object(result.structuredContent);
  }
  if (!Array.isArray(result.content)) {
    return {};
  }
  const block = result.content.map(object).find((item) => item.type === "text");
  try {
    return object(JSON.parse(string(block?.text)));
  } catch {
    return {};
  }
}
function receive(result: Record<string, unknown>) {
  const incoming = decode(result);
  data = {
    ...data,
    ...incoming,
    ...object(incoming.result),
    ...object(object(result._meta).hither),
  };
  if (done() && !finishedAt) {
    finishedAt = number(data.updatedAt) || Date.now();
  }
  render();
}
function theme(context: Record<string, unknown>) {
  if (context.theme === "light" || context.theme === "dark") {
    document.documentElement.dataset.theme = context.theme;
  }
  const variables = object(object(context.styles).variables);
  for (const [key, value] of Object.entries(variables)) {
    if (key.startsWith("--") && typeof value === "string") {
      document.documentElement.style.setProperty(key, value);
    }
  }
}
const app = bridge((method, params) => {
  if (method === "ui/resource-teardown") {
    stop();
  }
  if (method === "ui/notifications/tool-result") {
    receive(params);
  }
  if (method === "ui/notifications/tool-input") {
    input = object(params.arguments);
    render();
  }
  if (method === "ui/notifications/host-context-changed") {
    theme(params);
  }
});
function target(action: string) {
  if (action === "email") {
    return { name: "devices", args: { setupUrl: data.setupUrl } };
  }
  if (kind() === "connect") {
    return { name: "devices", args: { connectionId: data.connectionId } };
  }
  if (kind() === "transfer") {
    return { name: "transfer", args: { transferId: data.transferId } };
  }
  return { name: "jobs", args: { jobId: data.jobId } };
}
async function call(action: string) {
  const { name, args } = target(action);
  const result = await app.request("tools/call", {
    name,
    arguments: { action, ...args },
  });
  if (action === "email") {
    if (result.isError) {
      text("error", "The link could not be sent.");
      return;
    }
    emailSent = true;
    text("error", "");
    render();
    return;
  }
  receive(result);
}
function failure() {
  text("error", "The host could not complete this request.");
}
$("primary").addEventListener("click", () => {
  (kind() === "download"
    ? app.request("ui/open-link", { url: data.downloadUrl })
    : call("email")
  ).catch(failure);
});
$("cancel").addEventListener("click", () => {
  call("cancel").catch(failure);
});
$("again").addEventListener("click", () => {
  text("error", "Ask your assistant to fetch this file again.");
});
function copyLink() {
  navigator.clipboard
    .writeText(string(kind() === "download" ? data.downloadUrl : data.setupUrl))
    .catch(failure);
}
$("copylink").addEventListener("click", copyLink);
// Check often while the person is likely acting, then back off.
function pollDue() {
  const now = Date.now();
  return now - polledAt >= (now - started < 30_000 ? 3000 : 10_000);
}
const timer = setInterval(() => {
  render();
  if (!canPoll() || !pollDue()) {
    return;
  }
  if (!data.jobId && !data.connectionId && !data.transferId) {
    return;
  }
  polledAt = Date.now();
  busy = true;
  call("status")
    .catch(() => {
      stopped = true;
      failure();
    })
    .finally(() => {
      busy = false;
    })
    .catch(failure);
}, 1000);
const visibility = new IntersectionObserver((entries) => {
  visible = entries.some((entry) => entry.isIntersecting);
});
visibility.observe($("card"));
function canPoll() {
  return (
    visible &&
    !busy &&
    !stopped &&
    !document.hidden &&
    !done() &&
    !["download", "computers"].includes(kind()) &&
    !["active", "ended", "ready"].includes(status())
  );
}
function stop() {
  stopped = true;
  clearInterval(timer);
  visibility.disconnect();
}
window.addEventListener("pagehide", stop, { once: true });
app.initialize().catch(failure);
