import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { bundleTest } from "../support/rolldown.mjs";

const id = "a4ec1234-e80a-411c-838f-5104f4190123";
const file = {
  downloadUrl: "https://example.test/download",
  name: "invoice-march.pdf",
  path: "~/Documents/Invoices/invoice-march.pdf",
  size: 445_440,
  mimeType: "application/pdf",
  deviceName: "MacBook Air",
  downloadExpiresAt: Date.now() + 300_000,
};
const connection = {
  connectionId: id,
  agentName: "Claude",
  deviceName: "MacBook Air",
  setupUrl: "https://example.test/setup#key=synthetic",
  status: "pending",
  email: { defaultRecipient: "person@example.com" },
  permissions: {
    read: "all",
    write: "off",
    terminal: "sandboxed",
    browser: true,
    mcp: true,
    desktop: false,
  },
  online: true,
  expiresAt: Date.now() + 600_000,
};
const work = {
  jobId: id,
  status: "running",
  deviceName: "MacBook Air",
  operation: "shell.exec",
  submittedAt: Date.now() - 72_000,
};
const transfer = {
  // A transfer's ID is its call ID, `<deviceId>.<requestId>`.
  transferId: `${id}.${id}`,
  status: "uploading",
  size: 340 * 1024 * 1024,
  uploadedBytes: 120 * 1024 * 1024,
  expiresAt: Date.now() + 1_800_000,
};
/** @type {Array<[string,string,Record<string,unknown>,string,string,Record<string,unknown>?,string?]>} */
const cases = [
  [
    "connect",
    "computers",
    {
      devices: [
        { id, name: "MacBook Air", online: true, access_expires_at: null },
        {
          id: "b4ec1234-e80a-411c-838f-5104f4190123",
          name: "Studio PC",
          online: false,
          access_expires_at: Date.now() + 3_600_000,
        },
      ],
    },
    "2 computers",
    "connected",
    { devices: [] },
    "No computers yet",
  ],
  [
    "download",
    "transfer",
    { ...transfer, status: "completing" },
    "Preparing the transfer",
    "ready",
    transfer,
    "Preparing the transfer",
  ],
  [
    "download",
    "transfer-queued",
    {
      ...transfer,
      status: "queued",
      waitingFor: "computer_offline",
      queuePosition: 1,
      expiresAt: Date.now() + 12 * 3_600_000,
    },
    "Waiting for the computer to come online",
    "ready",
    transfer,
    "Preparing the transfer",
  ],
  ["download", "ready", file, "invoice-march.pdf", "ready"],
  [
    "download",
    "expired",
    { ...file, downloadExpiresAt: 1 },
    "This download has expired",
    "expired",
  ],
  ["connect", "pending", connection, "Let Claude use your computer", "waiting"],
  ["connect", "emailed", connection, "Let Claude use your computer", "waiting"],
  [
    "connect",
    "active",
    { ...connection, status: "active" },
    "Connected to MacBook Air",
    "connected",
  ],
  [
    "connect",
    "ended",
    { ...connection, status: "ended", endedReason: "revoked" },
    "Connection ended",
    "expired",
  ],
  ["pending", "running", work, "Running on MacBook Air", "running"],
  [
    "pending",
    "waiting",
    {
      ...work,
      status: "waiting_on_person",
      operation: "files.read",
      progress: { status: "waiting_on_person", path: "~/Documents/Invoices" },
    },
    "Waiting for you on MacBook Air",
    "waiting on you",
  ],
  [
    "pending",
    "finished",
    { ...work, status: "completed", reply: { result: { exitCode: 0 } } },
    "Finished on MacBook Air",
    "done",
  ],
  [
    "connect",
    "offline",
    { ...connection, status: "active", online: false },
    "Connected to MacBook Air",
    "connected",
  ],
  [
    "connect",
    "temporary",
    {
      ...connection,
      status: "active",
      temporary: true,
      permissions: {
        read: "off",
        write: "off",
        terminal: "sandboxed",
        browser: false,
        mcp: false,
        desktop: false,
      },
    },
    "Connected to MacBook Air",
    "connected",
  ],
  [
    "pending",
    "cancelled",
    { ...work, status: "cancelled", updatedAt: Date.now() },
    "Cancelled",
    "done",
  ],
  [
    "pending",
    "failed",
    {
      ...work,
      status: "failed",
      error: "Permission denied",
      updatedAt: Date.now(),
    },
    "Failed on MacBook Air",
    "done",
  ],
  [
    "connect",
    "full",
    {
      ...connection,
      status: "active",
      permissions: {
        read: "off",
        write: "off",
        terminal: "full",
        browser: false,
        mcp: false,
        desktop: false,
      },
    },
    "Connected to MacBook Air",
    "connected",
  ],
  [
    "pending",
    "file-finished",
    {
      ...work,
      status: "completed",
      operation: "files.read",
      reply: { result: { scannedBytes: 445_440 } },
    },
    "Finished on MacBook Air",
    "done",
  ],
];
for (const [status, title, view] of [
  ["queued", "Waiting for MacBook Air to come online", "queued"],
  ["running", "Running on MacBook Air", "running"],
  ["expired", "Expired", "finished"],
  ["outcome_unknown", "Outcome unknown", "finished"],
  ["unexpected", "Work status on MacBook Air", "unknown"],
]) {
  cases.push([
    "pending",
    `job-${status}`,
    { ...work, status, expiresAt: Date.now() + 60_000, expectedView: view },
    title,
    "running",
  ]);
}
cases.push([
  "pending",
  "full-job",
  { ...work, permissions: { terminal: "full" }, expectedView: "running" },
  "Running on MacBook Air",
  "running",
]);
// Exercise the rendered labels in both queued and running views, including
// missing operations and names that merely resemble a known prefix.
for (const [operation, label] of [
  ["shell.exec", "Terminal"],
  ["browser.call", "Browser"],
  ["desktop.call", "Desktop"],
  ["desktop.", "Desktop"],
  ["mcp.servers", "MCP servers"],
  ["mcp.tools", "MCP servers"],
  ["mcp.call", "MCP servers"],
  ["files.read", "Files"],
  ["unknown.call", "Work"],
  ["shellfish.call", "Work"],
  ["constructor.call", "Work"],
  [null, "Work"],
]) {
  for (const status of ["queued", "running"]) {
    cases.push([
      "pending",
      `family-${operation ?? "missing"}-${status}`,
      {
        ...work,
        operation,
        status,
        expectedFoot: label,
        expectedDetail:
          operation === "shell.exec"
            ? "npm run build"
            : label === "Work"
              ? (operation ?? "Work")
              : operation.split(".")[1]
                ? `${label} ${operation.split(".")[1]}`
                : label,
      },
      status === "queued"
        ? "Waiting for MacBook Air to come online"
        : "Running on MacBook Air",
      "running",
    ]);
  }
}
for (const mode of ["full", "sandboxed"]) {
  cases.push([
    "pending",
    `terminal-${mode}`,
    {
      ...work,
      permissions: { terminal: mode },
      expectedFoot: `Terminal (${mode === "full" ? "full access" : mode})`,
      command: "echo hello",
      expectedDetail: "echo hello",
    },
    "Running on MacBook Air",
    "running",
  ]);
}
const attribute = (value) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
export async function testCards() {
  const dir = await mkdtemp(join(tmpdir(), "hither-card-browser-"));
  try {
    const built = await bundleTest(
      {
        input: "src/server/card-html.ts",
      },
      {
        format: "es",
        codeSplitting: false,
      },
      false
    );
    await writeFile(join(dir, "cards.mjs"), built.output[0].code);
    const { cardHtml } = await import(pathToFileURL(join(dir, "cards.mjs")));
    const reference = JSON.parse(
      await readFile("tests/support/card-reference.json", "utf-8")
    );
    const artifacts = resolve(".output/cards");
    await mkdir(artifacts, { recursive: true });
    for (const theme of ["light", "dark"]) {
      for (const entry of cases) {
        const [kind, state, payload, title, target, start, startTitle] = entry;
        const ref = `<!doctype html><html data-theme="${theme}"><style>${reference.css}</style><body>${reference[kind][target]}</body></html>`;
        const initial =
          start ??
          (kind === "connect" ? connection : kind === "pending" ? work : file);
        const initialTitle =
          startTitle ??
          (kind === "connect"
            ? "Let Claude use your computer"
            : kind === "pending"
              ? "Running on MacBook Air"
              : "invoice-march.pdf");
        // Chromium virtual time can skip compositor callbacks. These fixtures
        // are visible; drive visibility and size reporting on its timer clock.
        const bootstrap = `<script>
 window.requestAnimationFrame=callback=>setTimeout(()=>callback(performance.now()),16);
 window.cancelAnimationFrame=id=>clearTimeout(id);
 window.ResizeObserver=class {constructor(callback){this.callback=callback;}observe(target){let last=-1;const poll=()=>{const size=target.getBoundingClientRect().height;if(size!==last){last=size;this.callback([{target}]);}this.timer=setTimeout(poll,16);};poll();}disconnect(){clearTimeout(this.timer);}unobserve(){}};
 window.IntersectionObserver=class {constructor(callback){this.callback=callback;}observe(){setTimeout(()=>this.callback([{isIntersecting:true}]),0);}disconnect(){}unobserve(){}};
 addEventListener('error',e=>{parent.document.body.dataset.failed='page error: '+e.message;});
 addEventListener('unhandledrejection',e=>{parent.document.body.dataset.failed='unhandled rejection: '+String(e.reason);});
 </script>`;
        const appHtml = cardHtml[kind].replace(
          '<html lang="en">',
          () => `<html lang="en">${bootstrap}`
        );
        const host = `<!doctype html><body style="margin:16px;background:${theme === "dark" ? "#1f1e1b" : "#f5f4ef"};font:13px system-ui;color:${theme === "dark" ? "#ece6d4" : "#2a3026"}"><div style="display:flex;gap:24px"><section><p>Approved A mockup</p><iframe style="border:0;width:560px;height:370px" srcdoc="${attribute(ref)}"></iframe></section><section><p>Implementation · ${state}</p><iframe id="app" style="border:0;width:560px;height:370px" srcdoc="${attribute(appHtml)}"></iframe></section></div><script>
 const frame=document.querySelector('#app');const payload=${JSON.stringify(payload)};const initial=${JSON.stringify(initial)};let phase=0;let reported=0;let observed=false;let polled=false;
 const send=(method,params)=>frame.contentWindow.postMessage({jsonrpc:'2.0',method,params},'*');
 const result=value=>send('ui/notifications/tool-result',{content:[{type:'text',text:JSON.stringify(value)}]});
 const check=()=>{const d=frame.contentDocument;if(!d)return;
 if(phase===1&&d.querySelector('#title')?.textContent===${JSON.stringify(initialTitle)}){phase=2;result(payload);return;}
 if(phase!==2||d.querySelector('#title')?.textContent!==${JSON.stringify(title)})return;
 if(payload.expectedView&&d.body.dataset.jobView!==payload.expectedView)return;
 if('${state}'==='full-job'&&!d.body.innerText.includes('Terminal (full access)'))return;
 const body=d.body.innerText;const detail=d.querySelector('#detail').textContent;
 if('${state}'==='expired'&&(!d.querySelector('#primary').hidden||!d.querySelector('#linkrow').hidden||!body.includes('invoice-march.pdf · ask your assistant')||d.querySelector('#again').hidden))return;
 if('${state}'==='ready'&&(d.querySelector('#linkrow').hidden||d.querySelector('#link').textContent!==${JSON.stringify(file.downloadUrl)}||!body.includes('435 KB')||!body.includes('PDF')||!body.includes('from MacBook Air')||d.querySelector('#primary').disabled))return;
 if('${state}'==='active'&&(!d.querySelector('#linkrow').hidden||!body.includes('Online · until you revoke it')||!body.includes('Terminal (sandboxed)')||!body.includes('MCP servers')))return;
 if('${state}'==='ended'&&!body.includes('Access was revoked'))return;
 if('${state}'==='waiting'&&(!body.includes('macOS is asking whether Hither can open ~/Documents/Invoices')||!d.querySelector('#foot').textContent.startsWith('Reading ~/Documents/Invoices')||!d.querySelector('#clock').textContent.startsWith('Waiting ')))return;
 if('${state}'==='finished'&&(!detail.includes('npm run build')||d.querySelector('#clock').textContent!=='Exit 0'||!d.querySelector('#foot').textContent.startsWith('Took ')||body.includes('so far')))return;
 if('${state}'==='offline'&&!body.includes('Offline · until you revoke it'))return;
 if('${state}'==='temporary'&&(!body.includes('Terminal (sandboxed)')||body.includes('until you revoke it')))return;
 if('${state}'==='computers'&&(!body.includes('MacBook Air')||!body.includes('Studio PC')||!body.includes('1 online')||!body.includes('Online · lasting')||!/Offline · until \\d/.test(body)||!d.querySelector('#footer').hidden))return;
 if('${state}'==='transfer'&&(!body.includes('120 MB of 340 MB')||d.querySelector('#bar').hidden||d.querySelector('#cancel').hidden||!d.querySelector('#clock').textContent.startsWith('Expires in')))return;
 if('${state}'==='transfer-queued'&&(d.querySelector('#cancel').hidden||!d.querySelector('#bar').hidden||!body.includes('Starts by itself')||!d.querySelector('#clock').textContent.startsWith('Waits until')))return;
 if('${state}'==='full'&&!body.includes('Terminal (full access)'))return;
 if('${state}'==='file-finished'&&d.querySelector('#clock').textContent!=='435 KB')return;
 if('${state}'==='failed'&&d.querySelector('#clock').textContent!=='Permission denied')return;
 if('${state}'==='cancelled'&&body.includes('so far'))return;
 if(/\\{\\s*"|445440|application\\/pdf/.test(detail)){document.body.dataset.failed='unformatted output';return;}
 if('${state}'==='running'&&!observed){observed=true;d.querySelector('#cancel').click();return;}
 if('${kind}'==='download'&&'${state}'==='ready'&&!observed){observed=true;d.querySelector('#primary').click();return;}
 if('${kind}'==='connect'&&'${state}'==='emailed'&&!observed){observed=true;d.querySelector('#primary').click();return;}
 if('${kind}'==='connect'&&'${state}'==='emailed'&&observed&&(!d.querySelector('#primary').disabled||!d.querySelector('#recipient').textContent.includes('Sent to')||d.querySelector('#error').textContent))return;
 if(('${state}'==='waiting'||'${state}'==='transfer')&&!polled)return;
 if(payload.expectedFoot&&d.querySelector('#foot').textContent!==payload.expectedFoot){document.body.dataset.failed='wrong operation family: '+d.querySelector('#foot').textContent;return;}
 if(payload.expectedDetail&&d.querySelector('#detail').textContent!==payload.expectedDetail){document.body.dataset.failed='wrong operation detail: '+d.querySelector('#detail').textContent;return;}
 const cardHeight=Math.ceil(d.querySelector('#card').getBoundingClientRect().height);document.body.dataset.passed=reported===cardHeight?'yes':'reported height '+reported+' is not the card height '+cardHeight;};
 window.addEventListener('message',event=>{if(event.source!==frame.contentWindow)return;const m=event.data;
 if(m.method==='ui/initialize'){frame.contentWindow.postMessage({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2026-07-28',hostInfo:{name:'test',version:'1'},hostCapabilities:{serverTools:{},openLinks:{}},hostContext:{theme:'${theme}'}}},'*');}
 if(m.method==='ui/notifications/size-changed'){reported=m.params.height;check();}
 if(m.method==='ui/notifications/initialized'){new MutationObserver(check).observe(frame.contentDocument.body,{attributes:true,childList:true,subtree:true,characterData:true});phase=1;send('ui/notifications/tool-input',{arguments:payload.operation?.startsWith('shell.')?{command:'npm run build'}:{path:'~/Documents/Invoices/invoice-march.pdf'}});result(initial);}
 if(m.method==='tools/call'){const a=m.params.arguments;if(a.action==='status'&&'${state}'==='transfer'){if(m.params.name!=='transfer'||a.transferId!==payload.transferId){document.body.dataset.failed='wrong transfer poll';return;}polled=true;}if(a.action==='status'&&'${kind}'==='pending'){if(m.params.name!=='jobs'||a.jobId!==payload.jobId){document.body.dataset.failed='wrong status poll';return;}polled=true;}if('${state}'==='computers'){document.body.dataset.failed='computers card made a host call';return;}if(!['cancel','email','status'].includes(a.action)){document.body.dataset.failed='wrong action';return;}if(a.action==='cancel'&&m.params.name!=='jobs'){document.body.dataset.failed='wrong tool';return;}frame.contentWindow.postMessage({jsonrpc:'2.0',id:m.id,result:{content:[{type:'text',text:JSON.stringify(payload)}]}},'*');check();}
 if(m.method==='ui/open-link'){if(m.params.url!==payload.downloadUrl){document.body.dataset.failed='wrong URL';return;}frame.contentWindow.postMessage({jsonrpc:'2.0',id:m.id,result:{}},'*');check();}
 });</script>`;
        const path = join(dir, `${kind}-${state}-${theme}.html`);
        await writeFile(path, host);
        const { stdout } = await promisify(execFile)(
          // Full Chromium in new headless mode can stay open after --dump-dom with a
          // fresh profile; the headless shell exits once the page is dumped.
          process.env.HITHER_TEST_HEADLESS_SHELL ?? "chrome-headless-shell",
          [
            "--headless",
            "--no-sandbox",
            "--disable-gpu",
            "--run-all-compositor-stages-before-draw",
            "--disable-renderer-backgrounding",
            "--disable-dev-shm-usage",
            "--allow-file-access-from-files",
            `--user-data-dir=${join(dir, kind + state + theme)}`,
            "--virtual-time-budget=10000",
            "--dump-dom",
            `--screenshot=${join(artifacts, `${kind}-${state}-${theme}.png`)}`,
            "--window-size=1200,500",
            pathToFileURL(path).href,
          ],
          { maxBuffer: 1_000_000, timeout: 30_000 }
        );
        assert.match(
          stdout,
          /data-passed="yes"/,
          `${kind} ${state} ${theme} renders its human state and host actions; host ${(/<body[^>]*>/.exec(stdout) ?? [""])[0]}`
        );
        assert.doesNotMatch(
          stdout,
          /data-failed=/,
          "The host receives only the intended actions and URLs"
        );
      }
    }
    console.log(
      "PASS: MCP card operation families and details, queued/running states, theme, computers list, transfer progress and polling, queued transfer, visible download link, size notifications matching the card height, pending→active, ready→expired, completed summary, email/cancel host calls, status polling, no page errors, and open-link"
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
if (process.argv[1]?.endsWith("/cards.mjs")) {
  await testCards();
}
