import { Check, Copy, Folder, Lock, Moon, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { appSelection } from "../lib/mcp-apps";
import { ConnectAiMenu } from "./ai-picker";
import { BrushMark } from "./brand";
import { startHandoff } from "./handoff-toast";
import { FeatureExplorer } from "./landing/feature-explorer";
import { HardwareClouds } from "./landing/hardware-clouds";
import { HeroStage } from "./landing/hero-stage";
import type { LandingTheme } from "./landing/hero-stage";
import { LandingArt } from "./landing/landing-art";
import { SetupStrip } from "./landing/setup-strip";
import { Button } from "./ui/button";

const THEME_STORAGE_KEY = "hither-landing-theme";

function readStoredTheme(): LandingTheme | null {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    return saved === "paper" || saved === "dark" ? saved : null;
  } catch {
    return null;
  }
}

function useLandingTheme() {
  const [override, setOverride] = useState<LandingTheme | null>(null);
  const [systemTheme, setSystemTheme] = useState<LandingTheme | null>(null);

  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Subscribes to OS prefers-color-scheme and loads any saved theme override from localStorage.
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const syncSystem = () => {
      setSystemTheme(media.matches ? "paper" : "dark");
    };
    setOverride(readStoredTheme());
    syncSystem();
    media.addEventListener("change", syncSystem);
    return () => {
      media.removeEventListener("change", syncSystem);
    };
  }, []);

  const theme = override ?? systemTheme;

  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Syncs the active landing theme onto documentElement so portaled Radix menus match.
  useEffect(() => {
    if (!theme) {
      return;
    }
    document.documentElement.dataset.landingTheme = theme;
    return () => {
      delete document.documentElement.dataset.landingTheme;
    };
  }, [theme]);

  const setTheme = (next: LandingTheme) => {
    setOverride(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      /* Ignore storage restrictions in private browsing. */
    }
  };

  return { theme, override, setTheme };
}

export function LandingPage({ origin }: { origin: string }) {
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const { theme, override, setTheme } = useLandingTheme();
  const mcpUrl = `${origin}/mcp`;

  const copyMcp = () => {
    void startHandoff({
      copy: mcpUrl,
      message: "Copied MCP URL.",
      selection: appSelection("Other", "landing", "copy_mcp_url"),
    });
    setCopiedUrl(true);
    window.setTimeout(() => {
      setCopiedUrl(false);
    }, 1500);
  };

  return (
    <div className="landing-page-root" data-theme={override ?? undefined}>
      <div className="landing-shell">
        <LeftRail
          mcpUrl={mcpUrl}
          copiedUrl={copiedUrl}
          onCopyMcp={copyMcp}
          theme={theme ?? "dark"}
          onThemeChange={setTheme}
        />

        <div className="landing-main">
          <MobileTopBar theme={theme ?? "dark"} onThemeChange={setTheme} />

          <main>
            <section className="landing-inner landing-hero">
              <h1 className="landing-hero-title">
                Your devices here,
                <br />
                for your AI agents <EverywhereDoodles />
              </h1>
              <p className="landing-hero-sub">
                Let Claude, ChatGPT, Gemini, or agents like Poke and Instinct
                safely work on your devices.
              </p>
              <div className="landing-hero-actions">
                <ConnectAiMenu
                  origin={origin}
                  open={launcherOpen}
                  onOpenChange={setLauncherOpen}
                />

                <div className="landing-endpoint-pill landing-endpoint-mobile">
                  <span className="landing-endpoint-text">{mcpUrl}</span>
                  <button
                    type="button"
                    className="landing-copy-chip"
                    onClick={copyMcp}
                  >
                    {copiedUrl ? (
                      <Check className="size-3" aria-hidden="true" />
                    ) : (
                      <Copy className="size-3" aria-hidden="true" />
                    )}
                    <span>{copiedUrl ? "Copied" : "Copy"}</span>
                  </button>
                </div>
              </div>
            </section>

            <div className="landing-inner landing-stage-wrap">
              <HeroStage theme={theme} />
            </div>

            <SkyFeatureTrio />
            <div className="landing-inner landing-split-wrap">
              <FeatureExplorer theme={theme} />
            </div>
            <HardwareClouds theme={theme ?? "dark"} />
            <SetupStrip origin={origin} />
          </main>

          <LandingFooter />
        </div>
      </div>
    </div>
  );
}

function LeftRail({
  mcpUrl,
  copiedUrl,
  onCopyMcp,
  theme,
  onThemeChange,
}: {
  mcpUrl: string;
  copiedUrl: boolean;
  onCopyMcp: () => void;
  theme: LandingTheme;
  onThemeChange: (next: LandingTheme) => void;
}) {
  const shortUrl = mcpUrl.replace(/^https?:\/\//, "");
  return (
    <aside className="landing-rail" aria-label="Site navigation">
      <div>
        <a href="/" className="landing-rail-brand" aria-label="Hither home">
          <BrushMark size={24} />
          <span>Hither</span>
        </a>

        <nav className="landing-rail-nav" aria-label="Main">
          <a href="/" className="landing-rail-link" data-active="true">
            Home
          </a>
          <a href="/docs" className="landing-rail-link">
            Docs
          </a>
          <a href="/docs/security" className="landing-rail-link">
            Security
          </a>
          <div className="landing-rail-divider" />
          <a href="/dashboard" className="landing-rail-link">
            Log in
          </a>
          <a href="/auth" className="landing-rail-link">
            Sign up
          </a>
        </nav>
      </div>

      <div className="landing-rail-bottom">
        <div
          className="landing-rail-theme"
          role="group"
          aria-label="Color theme"
        >
          <button
            type="button"
            className="landing-rail-theme-btn"
            aria-label="Light theme"
            aria-pressed={theme === "paper"}
            data-active={theme === "paper"}
            onClick={() => {
              onThemeChange("paper");
            }}
          >
            <Sun className="size-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="landing-rail-theme-btn"
            aria-label="Dark theme"
            aria-pressed={theme === "dark"}
            data-active={theme === "dark"}
            onClick={() => {
              onThemeChange("dark");
            }}
          >
            <Moon className="size-3.5" aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          className="landing-rail-mcp"
          data-copied={copiedUrl}
          onClick={onCopyMcp}
          title={mcpUrl}
          aria-label={copiedUrl ? "Copied MCP URL" : `Copy ${mcpUrl}`}
        >
          <span className="landing-rail-mcp-url">{shortUrl}</span>
          <span className="landing-rail-mcp-icon" aria-hidden="true">
            {copiedUrl ? (
              <Check className="size-3.5" />
            ) : (
              <Copy className="size-3.5" />
            )}
          </span>
        </button>
      </div>
    </aside>
  );
}

function MobileTopBar({
  theme,
  onThemeChange,
}: {
  theme: LandingTheme;
  onThemeChange: (next: LandingTheme) => void;
}) {
  return (
    <header className="landing-mobile-bar">
      <a href="/" className="landing-rail-brand mb-0" aria-label="Hither home">
        <BrushMark size={22} />
        <span>Hither</span>
      </a>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={
            theme === "paper" ? "Switch to dark theme" : "Switch to light theme"
          }
          onClick={() => {
            onThemeChange(theme === "paper" ? "dark" : "paper");
          }}
        >
          {theme === "paper" ? (
            <Moon className="size-3.5" aria-hidden="true" />
          ) : (
            <Sun className="size-3.5" aria-hidden="true" />
          )}
        </Button>
        <a href="/dashboard" className="landing-btn-outline h-8 px-3 text-xs">
          Sign in
        </a>
      </div>
    </header>
  );
}

interface MiniToolSample {
  call: string;
  keyA: string;
  valA: string;
  keyB: string;
  valB: string;
  valBClass: string;
}

const miniToolSamples: MiniToolSample[] = [
  {
    call: 'files_read("~/Work/rent-lease.pdf")',
    keyA: "status",
    valA: '"complete"',
    keyB: "clause",
    valB: '"12. Renewal term..."',
    valBClass: "text-success",
  },
  {
    call: 'spreadsheet_edit("~/Work/Q3-budget.xlsx")',
    keyA: "sheet",
    valA: '"Totals"',
    keyB: "updated",
    valB: '"4 cells"',
    valBClass: "text-success",
  },
  {
    call: 'slides_review("~/Work/project-deck.pptx")',
    keyA: "slides",
    valA: "14",
    keyB: "notes",
    valB: '"3 edits ready"',
    valBClass: "text-primary",
  },
  {
    call: 'browser("check order status")',
    keyA: "profile",
    valA: '"private-copy"',
    keyB: "result",
    valB: '"Arriving Thu"',
    valBClass: "text-marigold",
  },
];

interface FolderRuleDemo {
  id: "work" | "downloads" | "private";
  path: string;
}

const folderRuleList: FolderRuleDemo[] = [
  { id: "work", path: "~/Work" },
  { id: "downloads", path: "~/Downloads" },
  { id: "private", path: "~/Private" },
];

function SkyFeatureTrio() {
  const [approval, setApproval] = useState<"pending" | "allowed" | "denied">(
    "pending"
  );
  const [folders, setFolders] = useState({
    work: true,
    downloads: true,
    private: false,
  });
  const [toolIdx, setToolIdx] = useState(0);
  const sample = miniToolSamples[toolIdx]!;

  return (
    <section
      className="landing-inner landing-section"
      aria-labelledby="trio-title"
    >
      <div className="landing-section-head-row">
        <h2 id="trio-title" className="landing-section-head">
          Only what you say yes to.
        </h2>
        <LandingArt
          src="/art/gouache/desk-cozy.webp"
          width={400}
          height={314}
          className="landing-section-gouache"
        />
      </div>

      <div className="landing-trio">
        <article className="landing-trio-card">
          <div className="landing-sky-frame">
            <LandingArt
              src="/art/sky-approval.webp"
              className="landing-sky-art"
            />
            <div className="landing-mini-card">
              <div className="font-serif text-base leading-tight">
                Allow Claude on Studio Mac?
              </div>
              <div className="text-muted-foreground mt-0.5 mb-3 text-xs">
                Runs as you · expires in 24h
              </div>
              {approval === "pending" ? (
                <div className="grid grid-cols-[1fr_1.4fr] gap-2">
                  <button
                    type="button"
                    className="landing-mini-action landing-mini-deny"
                    onClick={() => {
                      setApproval("denied");
                    }}
                  >
                    Deny
                  </button>
                  <button
                    type="button"
                    className="landing-mini-action landing-mini-allow"
                    onClick={() => {
                      setApproval("allowed");
                    }}
                  >
                    Allow 24h
                  </button>
                </div>
              ) : (
                <div className="landing-mini-stamp" data-decision={approval}>
                  <span>
                    {approval === "allowed"
                      ? "Approved locally · 24h"
                      : "Denied · nothing ran"}
                  </span>
                  <button
                    type="button"
                    className="landing-mini-reset"
                    onClick={() => {
                      setApproval("pending");
                    }}
                  >
                    Reset
                  </button>
                </div>
              )}
            </div>
          </div>
          <h3 className="landing-trio-title">Approved at the keyboard</h3>
          <p className="landing-trio-desc">
            No AI sees your computer until you approve it on the machine itself.
            Desktop control and full Terminal each ask separately.
          </p>
        </article>

        <article className="landing-trio-card">
          <div className="landing-sky-frame">
            <LandingArt
              src="/art/sky-sandbox.webp"
              className="landing-sky-art"
            />
            <div className="landing-mini-card">
              {folderRuleList.map((folder) => {
                const allowed = folders[folder.id];
                return (
                  <button
                    key={folder.id}
                    type="button"
                    className="landing-mini-row"
                    aria-pressed={allowed}
                    onClick={() => {
                      setFolders((prev) => ({
                        ...prev,
                        [folder.id]: !prev[folder.id],
                      }));
                    }}
                  >
                    <span className="inline-flex items-center gap-2 font-mono text-[0.75rem]">
                      <Folder
                        className="size-3.5 opacity-70"
                        aria-hidden="true"
                      />
                      <span>{folder.path}</span>
                    </span>
                    <span className="landing-folder-tag" data-allowed={allowed}>
                      {allowed ? "Allowed" : "Blocked"}
                    </span>
                  </button>
                );
              })}
              <div className="landing-mini-row landing-mini-row-locked">
                <span className="inline-flex items-center gap-2 text-[0.75rem]">
                  <Lock className="size-3.5 opacity-70" aria-hidden="true" />
                  <span>Passwords &amp; Keychain</span>
                </span>
                <span className="landing-folder-tag" data-allowed="false">
                  Locked
                </span>
              </div>
            </div>
          </div>
          <h3 className="landing-trio-title">Folder rules per AI</h3>
          <p className="landing-trio-desc">
            Share your Work folder and keep private files, passwords, and
            keychains off limits. Every AI gets its own folder rules.
          </p>
        </article>

        <article className="landing-trio-card">
          <div className="landing-sky-frame">
            <LandingArt src="/art/sky-mcp.webp" className="landing-sky-art" />
            <button
              type="button"
              className="landing-mini-code"
              aria-label="Show next local tool example"
              onClick={() => {
                setToolIdx((prev) => (prev + 1) % miniToolSamples.length);
              }}
            >
              <div className="text-primary truncate">{sample.call}</div>
              <div className="mt-1 opacity-70">{"{"}</div>
              <div className="pl-3">
                "{sample.keyA}":{" "}
                <span className="text-marigold">{sample.valA}</span>,
              </div>
              <div className="pl-3">
                "{sample.keyB}":{" "}
                <span className={sample.valBClass}>{sample.valB}</span>
              </div>
              <div className="opacity-70">{"}"}</div>
            </button>
          </div>
          <h3 className="landing-trio-title">Built-in local tools</h3>
          <p className="landing-trio-desc">
            Read PDFs and spreadsheets, edit presentations, run commands, move
            large files, or check a page in a private browser.
          </p>
        </article>
      </div>
    </section>
  );
}

function LandingFooter() {
  return (
    <footer className="landing-inner landing-footer">
      <div className="flex items-center gap-2.5">
        <BrushMark size={20} />
        <span className="text-foreground font-serif text-base">Hither</span>
      </div>
      <nav aria-label="Footer" className="landing-footer-links">
        <a href="/docs">Docs</a>
        <a href="/docs/security">Security</a>
        <a href="/docs/apps">Setup guides</a>
        <a href="/skill.md">Agent instructions</a>
        <a href="/support">Support</a>
        <a href="/privacy">Privacy</a>
        <a href="/terms">Terms</a>
      </nav>
    </footer>
  );
}

const doodleNames = [
  "kite",
  "tree",
  "train",
  "mug",
  "plane",
  "laptop",
  "balloon",
  "swash",
  "bird",
  "cloud",
];

interface Doodle {
  id: string;
  name: string;
  x: number;
  y: number;
  size: number;
  tilt: number;
  delay: number;
}

/* Slots around the word as fractions of its box (plus px offsets), loosely after
   2.computer: one above-left, one above, three trailing off to the right. */
const doodleSlots = [
  { fx: 0.12, fy: -0.5, ox: 0, oy: 0 },
  { fx: 0.62, fy: -0.7, ox: 0, oy: 0 },
  { fx: 1, fy: 0.05, ox: 56, oy: 0 },
  { fx: 1, fy: 1, ox: 34, oy: 14 },
  { fx: 1, fy: -0.55, ox: 130, oy: 0 },
];

const scribblePath =
  "M-8 14 L30 -6 L-6 40 L66 -4 L-4 70 L100 8 L6 104 L106 40 L40 108 L106 76 L82 108";

/** On hover (or tap on touch screens), "everywhere." scribbles in five doodles around itself. */
function EverywhereDoodles() {
  const [doodles, setDoodles] = useState<Doodle[]>([]);
  const [leaving, setLeaving] = useState(false);
  const wordRef = useRef<HTMLSpanElement>(null);
  const round = useRef(0);

  const scatter = () => {
    const word = wordRef.current;
    if (!word) {
      return;
    }
    round.current += 1;
    setLeaving(false);
    const line = word.parentElement?.getBoundingClientRect().right ?? 0;
    const room = line - word.getBoundingClientRect().right;
    setDoodles(
      makeDoodles(round.current, word.offsetWidth, word.offsetHeight, room)
    );
  };

  return (
    <span
      ref={wordRef}
      className="landing-everywhere"
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") {
          scatter();
        }
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") {
          setLeaving(true);
        }
      }}
      onPointerUp={(event) => {
        if (event.pointerType === "mouse") {
          return;
        }
        if (doodles.length > 0 && !leaving) {
          setLeaving(true);
        } else {
          scatter();
        }
      }}
    >
      everywhere.
      <span
        className="landing-doodles"
        data-leaving={leaving}
        aria-hidden="true"
        onTransitionEnd={() => {
          if (leaving) {
            setDoodles([]);
          }
        }}
      >
        {doodles.map((doodle) => (
          <svg
            key={doodle.id}
            className="landing-doodle"
            viewBox="0 0 100 100"
            style={
              {
                left: doodle.x,
                top: doodle.y,
                width: doodle.size,
                height: doodle.size,
                rotate: `${doodle.tilt}deg`,
                "--doodle-delay": `${doodle.delay}ms`,
              } as React.CSSProperties
            }
          >
            <defs>
              <pattern
                id={`${doodle.id}-paint`}
                patternUnits="userSpaceOnUse"
                width="100"
                height="100"
              >
                <image
                  href={`/art/doodles/doodle-${doodle.name}.webp`}
                  width="100"
                  height="100"
                />
              </pattern>
            </defs>
            <path
              d={scribblePath}
              pathLength={1}
              className="landing-doodle-scribble"
              stroke={`url(#${doodle.id}-paint)`}
            />
          </svg>
        ))}
      </span>
    </span>
  );
}

/* On narrow screens the word wraps to its own line with text above and below,
   so the doodles shrink into a zigzag row in the free space to its right. */
function makeDoodles(
  round: number,
  width: number,
  height: number,
  room: number
): Doodle[] {
  const names = doodleNames.toSorted(() => Math.random() - 0.5);
  const compact = room < 200;
  const step = Math.min(34, Math.max(24, (room - 30) / 4.5));
  return doodleSlots.map((slot, index) => ({
    id: `doodle-${round}-${index}`,
    name: names[index]!,
    x: compact
      ? width + 22 + index * step
      : slot.fx * width + slot.ox + (Math.random() - 0.5) * 16,
    y: compact
      ? height * (index % 2 === 0 ? 0.3 : 0.75)
      : slot.fy * height + slot.oy + (Math.random() - 0.5) * 12,
    size: compact ? 36 + Math.random() * 8 : 54 + Math.random() * 18,
    tilt: (Math.random() - 0.5) * 18,
    delay: index * 70 + Math.floor(Math.random() * 40),
  }));
}
