import { ArrowRight } from "lucide-react";
import { useState } from "react";

import type { LandingTheme } from "./hero-stage";

type TerminalMode = "sandboxed" | "full" | "off";

interface ExplorerPerms {
  files: boolean;
  terminal: TerminalMode;
  browser: boolean;
  desktop: boolean;
}

type ExplorerTab = "permissions" | "lid" | "network" | "security";

const tabs: { id: ExplorerTab; num: string; label: string }[] = [
  { id: "permissions", num: "01", label: "Permissions" },
  { id: "lid", num: "02", label: "When the lid is closed" },
  { id: "network", num: "03", label: "Any network" },
  { id: "security", num: "04", label: "Security" },
];

export function FeatureExplorer({ theme }: { theme: LandingTheme | null }) {
  const [active, setActive] = useState<ExplorerTab>("permissions");
  const [perms, setPerms] = useState<ExplorerPerms>({
    files: true,
    terminal: "sandboxed",
    browser: false,
    desktop: false,
  });

  return (
    <section
      id="how"
      className="landing-split scroll-mt-6"
      aria-label="How Hither works"
    >
      <div className="landing-split-left">
        <h2 className="landing-split-heading">How access actually works.</h2>
        <div className="landing-split-tabs" role="tablist">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active === tab.id}
              data-active={active === tab.id}
              className="landing-split-tab"
              onClick={() => {
                setActive(tab.id);
              }}
            >
              <span className="landing-split-tab-num">{tab.num}</span>
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="landing-split-right" key={active}>
        {active === "permissions" && (
          <PermissionsPane perms={perms} onPermsChange={setPerms} />
        )}
        {active === "lid" && <LidQueuePane theme={theme} />}
        {active === "network" && <AnyNetworkPane />}
        {active === "security" && <SecurityModelPane />}
      </div>
    </section>
  );
}

type SwitchState = "on" | "warn" | "off";
type ProbeOutcome = "allow" | "warn" | "block";

const terminalNotes: Record<TerminalMode, string> = {
  sandboxed: "Sandboxed · blocks passwords & private folders",
  full: "Full user shell · local yes required",
  off: "Off",
};

const terminalStates: Record<TerminalMode, SwitchState> = {
  sandboxed: "on",
  full: "warn",
  off: "off",
};

const nextTerminal: Record<TerminalMode, TerminalMode> = {
  sandboxed: "full",
  full: "off",
  off: "sandboxed",
};

interface PolicyProbe {
  call: string;
  badge: string;
  outcome: ProbeOutcome;
}

function evaluateProbes(perms: ExplorerPerms): PolicyProbe[] {
  const { files, terminal, browser, desktop } = perms;
  const privateProbe: PolicyProbe =
    terminal === "full"
      ? {
          call: 'read("~/Private/bank-logins.txt")',
          badge: "Full shell",
          outcome: "warn",
        }
      : terminal === "sandboxed"
        ? {
            call: 'read("~/Private/bank-logins.txt")',
            badge: "Refused by sandbox",
            outcome: "block",
          }
        : {
            call: 'read("~/Private/bank-logins.txt")',
            badge: "Terminal off",
            outcome: "block",
          };

  return [
    {
      call: 'read("~/Work/rent-lease.pdf")',
      badge: files ? "Allowed" : "Files off",
      outcome: files ? "allow" : "block",
    },
    privateProbe,
    {
      call: 'browser("check order status")',
      badge: browser ? "Private profile" : "Browser off",
      outcome: browser ? "allow" : "block",
    },
    {
      call: 'desktop.open("Keynote")',
      badge: desktop ? "Background input" : "Desktop off",
      outcome: desktop ? "warn" : "block",
    },
  ];
}

function PermToggleRow({
  name,
  note,
  state,
  onClick,
}: {
  name: string;
  note: string;
  state: SwitchState;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="landing-perm-row"
      aria-label={`${name}: ${note}`}
      onClick={onClick}
    >
      <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
        <span className="font-semibold">{name}</span>
        <span className="text-muted-foreground text-xs">{note}</span>
      </span>
      <span className="landing-perm-switch" data-state={state} />
    </button>
  );
}

function PermissionsPane({
  perms,
  onPermsChange,
}: {
  perms: ExplorerPerms;
  onPermsChange: (next: ExplorerPerms) => void;
}) {
  const { files, terminal, browser, desktop } = perms;
  const [cursorRun, setCursorRun] = useState(0);
  const probes = evaluateProbes(perms);

  return (
    <div className="landing-pane-enter relative">
      <h3 className="landing-pane-title">
        Give each AI its own rules on the same machine.
      </h3>

      <div className="landing-perm-list">
        <PermToggleRow
          name="Files"
          note={files ? "Read & write · ~/Work only" : "Off"}
          state={files ? "on" : "off"}
          onClick={() => {
            onPermsChange({ ...perms, files: !files });
          }}
        />
        <PermToggleRow
          name="Terminal"
          note={terminalNotes[terminal]}
          state={terminalStates[terminal]}
          onClick={() => {
            onPermsChange({ ...perms, terminal: nextTerminal[terminal] });
          }}
        />
        <PermToggleRow
          name="Browser"
          note={browser ? "Private Chromium · copied sign-ins" : "Off"}
          state={browser ? "on" : "off"}
          onClick={() => {
            onPermsChange({ ...perms, browser: !browser });
          }}
        />
        <PermToggleRow
          name="Desktop & Local MCP"
          note={
            desktop
              ? "Background input · lasting connections only"
              : "Off · asks separately on the machine"
          }
          state={desktop ? "warn" : "off"}
          onClick={() => {
            const next = !desktop;
            if (next) {
              setCursorRun((run) => run + 1);
            }
            onPermsChange({ ...perms, desktop: next });
          }}
        />
      </div>

      <div className="landing-probe-panel relative" role="status">
        <div className="landing-probe-grid">
          {probes.map((probe) => (
            <div key={probe.call} className="landing-probe-row">
              <span className="landing-probe-call">{probe.call}</span>
              <span
                className="landing-probe-badge"
                data-outcome={probe.outcome}
              >
                {probe.badge}
              </span>
            </div>
          ))}
        </div>

        {/* Cameo of Hither's real labeled background agent cursor when Desktop turns on. */}
        {desktop && cursorRun > 0 && (
          <div
            key={cursorRun}
            className="landing-agent-cursor"
            aria-hidden="true"
          >
            <svg
              viewBox="0 0 18 18"
              className="fill-marigold stroke-paper size-4"
            >
              <path
                d="M2.5 1.8 L14.8 9.2 L9.3 10.6 L6.8 15.8 Z"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
            </svg>
            <span className="landing-agent-cursor-tag">claude</span>
          </div>
        )}
      </div>
    </div>
  );
}

const queueSlots = Array.from({ length: 24 }, (_, idx) => idx);

function LidQueuePane({ theme }: { theme: LandingTheme | null }) {
  const [lidOpen, setLidOpen] = useState(false);
  const isLight = theme === "paper";
  const closedSrc = isLight
    ? "/art/laptop/iso-closed-light.webp"
    : "/art/laptop/iso-closed.webp";
  const openSrc = isLight
    ? "/art/laptop/iso-open-light.webp"
    : "/art/laptop/iso-open.webp";

  return (
    <div className="landing-pane-enter">
      <h3 className="landing-pane-title">
        Ask from the train. It runs when you open the lid.
      </h3>

      <div className="landing-lid-stage">
        <button
          type="button"
          className="landing-laptop-btn"
          aria-pressed={lidOpen}
          aria-label={
            lidOpen ? "Close laptop lid preview" : "Open laptop lid preview"
          }
          onClick={() => {
            setLidOpen((prev) => !prev);
          }}
        >
          <span className="landing-iso-laptop" data-open={lidOpen}>
            {theme && (
              <>
                <img
                  src={closedSrc}
                  alt=""
                  className="landing-iso-closed"
                  loading="lazy"
                  decoding="async"
                />
                <img
                  src={openSrc}
                  alt=""
                  className="landing-iso-open"
                  loading="lazy"
                  decoding="async"
                />
              </>
            )}
            <span className="landing-iso-screen">
              <TunnelScreen />
            </span>
          </span>
        </button>

        <div className="flex flex-col items-start gap-3">
          <div className="landing-lid-state" data-open={lidOpen}>
            {lidOpen ? "Awake" : "Asleep"}
          </div>
          <p className="text-muted-foreground text-sm leading-relaxed">
            {lidOpen
              ? "As soon as your Mac wakes up, waiting jobs run in order and send the answer straight back to your chat."
              : "Your Mac is asleep in your bag. Hither holds the task for up to 12 hours instead of failing."}
          </p>
          <button
            type="button"
            className="landing-btn-outline"
            onClick={() => {
              setLidOpen((prev) => !prev);
            }}
          >
            {lidOpen ? "Close lid" : "Open lid"}
          </button>
        </div>

        <div className="landing-queue-row" role="status">
          <div className="landing-queue-job">
            Diff ~/Contracts/redline-v3.docx against v2.docx
          </div>
          <div className="landing-queue-dots" aria-hidden="true">
            {queueSlots.map((slot) => (
              <div
                key={slot}
                className="landing-q-dot"
                data-state={lidOpen ? "done" : slot < 9 ? "wait" : "idle"}
                style={
                  lidOpen ? { transitionDelay: `${slot * 18}ms` } : undefined
                }
              />
            ))}
          </div>
          <div
            className="landing-queue-caption"
            data-state={lidOpen ? "done" : "wait"}
          >
            {lidOpen
              ? "Finished in 1.8s on wake · clause diff returned to Claude"
              : "Waiting for your Mac to wake (held up to 12 hours)"}
          </div>
        </div>
      </div>
    </div>
  );
}

const tunnelRings = [0, 1, 2, 3, 4];
const tunnelAgents = [
  { label: "claude", dx: -44, dy: -22, delay: 0 },
  { label: "codex", dx: 42, dy: 20, delay: 0.9 },
  { label: "gemini", dx: 38, dy: -24, delay: 1.8 },
  { label: "poke", dx: -40, dy: 22, delay: 2.7 },
];

/** Agents arrive from the far end of a tunnel into the screen. */
function TunnelScreen() {
  return (
    <svg viewBox="0 0 160 100" className="landing-tunnel" aria-hidden="true">
      {tunnelRings.map((ring) => {
        const k = 1 - ring * 0.2;
        return (
          <rect
            key={ring}
            x={80 - 74 * k}
            y={54 - 38 * k}
            width={148 * k}
            height={76 * k}
            className="landing-tunnel-ring"
          />
        );
      })}
      <path
        d="M6 16 L65.2 46.4 M154 16 L94.8 46.4 M6 92 L65.2 61.6 M154 92 L94.8 61.6"
        className="landing-tunnel-ring"
      />
      {tunnelAgents.map((agent) => (
        <g
          key={agent.label}
          className="landing-tunnel-agent"
          style={
            {
              "--tunnel-dx": `${agent.dx}px`,
              "--tunnel-dy": `${agent.dy}px`,
              animationDelay: `${agent.delay}s`,
            } as React.CSSProperties
          }
        >
          <rect x="65" y="48.5" width="30" height="11" rx="1.5" />
          <text x="80" y="56">
            {agent.label}
          </text>
        </g>
      ))}
      <text x="6" y="12.5" className="landing-tunnel-status">
        hither · 4 active connections
      </text>
    </svg>
  );
}

interface NetworkScenario {
  id: string;
  label: string;
  obstacle: string;
  result: string;
}

const networkScenarios: NetworkScenario[] = [
  {
    id: "hotel",
    label: "Hotel & cafe Wi-Fi",
    obstacle: "Public Wi-Fi blocks incoming connections to your laptop.",
    result:
      "Open your laptop and it connects right away. No VPN or manual tunnel.",
  },
  {
    id: "corp",
    label: "Office network",
    obstacle: "Locked-down office networks block personal VPNs and open ports.",
    result: "Works behind corporate Wi-Fi without asking IT for exceptions.",
  },
  {
    id: "home",
    label: "Home Wi-Fi",
    obstacle: "Home routers hide your machine behind changing ISP addresses.",
    result:
      "Reach your home Mac mini or Linux box with zero router setup or port forwarding.",
  },
  {
    id: "vpc",
    label: "Private cloud box",
    obstacle: "Remote cloud VMs often have no public web address at all.",
    result:
      "Install the helper once and reach the box with zero open ports or jump servers.",
  },
];

function AnyNetworkPane() {
  const [selectedId, setSelectedId] = useState(networkScenarios[0]!.id);
  const current =
    networkScenarios.find((item) => item.id === selectedId) ??
    networkScenarios[0]!;

  return (
    <div className="landing-pane-enter">
      <h3 className="landing-pane-title">
        Cloud AIs can't join your VPN. They don't have to.
      </h3>

      <div className="landing-net-pills" role="tablist">
        {networkScenarios.map((scenario) => (
          <button
            key={scenario.id}
            type="button"
            role="tab"
            aria-selected={scenario.id === current.id}
            data-active={scenario.id === current.id}
            className="landing-net-pill"
            onClick={() => {
              setSelectedId(scenario.id);
            }}
          >
            {scenario.label}
          </button>
        ))}
      </div>

      <div className="landing-verdict mt-0 mb-5">
        <div>
          <strong className="text-foreground">The snag:</strong>{" "}
          {current.obstacle}
        </div>
        <div>
          <strong className="text-foreground">With Hither:</strong>{" "}
          {current.result}
        </div>
      </div>

      <table className="landing-compare-table">
        <thead>
          <tr>
            <th>Approach</th>
            <th>Router setup</th>
            <th>Works with cloud AIs</th>
            <th>Asleep machine</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="font-semibold">Hither</td>
            <td className="text-primary font-medium">None</td>
            <td className="text-primary font-medium">
              Yes (Claude, ChatGPT, Poke)
            </td>
            <td className="text-primary font-medium">Waits up to 12h</td>
          </tr>
          <tr>
            <td>SSH / port forward</td>
            <td className="text-muted-foreground">Open port + DNS</td>
            <td className="text-muted-foreground">Only if agent speaks SSH</td>
            <td className="text-muted-foreground">Connection refused</td>
          </tr>
          <tr>
            <td>Mesh VPN</td>
            <td className="text-muted-foreground">Daemon + ACLs</td>
            <td className="text-muted-foreground">No (can't join your VPN)</td>
            <td className="text-muted-foreground">Times out</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

const securityLayers = [
  {
    id: "sandbox",
    title: "Sandboxed shell by default",
    body: "Terminal runs inside macOS Seatbelt or Linux Bubblewrap, blocking .env files, ~/.ssh, browser profiles, and system keychains unless you opt into full access locally.",
  },
  {
    id: "recheck",
    title: "Your machine has final say",
    body: "Hither checks permissions before sending a call, and the helper checks them again on your machine before running anything.",
  },
  {
    id: "revoke",
    title: "Encrypted & instant to cut off",
    body: "Waiting tasks and file transfers expire automatically. Disconnect any agent from the Hither window or dashboard, or run hither revoke on the machine.",
  },
] as const;

function SecurityModelPane() {
  return (
    <div className="landing-pane-enter">
      <h3 className="landing-pane-title">
        Checked twice before anything runs.
      </h3>

      <div className="landing-sec-grid">
        {securityLayers.map((layer) => (
          <div key={layer.id} className="landing-sec-card">
            <div className="text-sm font-semibold">{layer.title}</div>
            <p className="text-muted-foreground mt-2 text-xs leading-relaxed">
              {layer.body}
            </p>
          </div>
        ))}
      </div>

      <div className="mt-5">
        <a
          href="/docs/security"
          className="text-primary inline-flex items-center gap-1.5 text-sm font-medium hover:underline"
        >
          <span>Read how Hither security works</span>
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}
