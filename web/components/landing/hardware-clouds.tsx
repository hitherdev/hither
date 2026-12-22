import { useEffect, useRef } from "react";

import type { LandingTheme } from "./hero-stage";

type MachineShape = "laptop" | "server" | "devbox";

interface LatticeDot {
  nx: number;
  ny: number;
  base: number;
  seed: number;
  ox: number;
  oy: number;
  vx: number;
  vy: number;
  energy: number;
}

interface PointerState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  activity: number;
  hover: boolean;
  burstX: number;
  burstY: number;
  burst: number;
}

interface CanvasBounds {
  width: number;
  height: number;
  scale: number;
  cx: number;
  cy: number;
}

interface DotPalette {
  lo: [number, number, number];
  hi: [number, number, number];
  minAlpha: number;
  gamma: number;
}

const GLYPHS = "#01=+*:%$@";
const CELL = 4;
const DOT_SIZE = 2.4;
const HOVER_RADIUS = 52;
const BURST_RADIUS = 88;
const STIFFNESS = 0.165;
const DAMPING = 0.77;

const themePalettes: Record<LandingTheme, DotPalette> = {
  dark: { lo: [34, 66, 118], hi: [152, 198, 246], minAlpha: 0.36, gamma: 1 },
  paper: {
    lo: [164, 184, 204],
    hi: [24, 68, 122],
    minAlpha: 0.28,
    gamma: 1.65,
  },
};

const machines: {
  shape: MachineShape;
  num: string;
  title: string;
  desc: string;
}[] = [
  {
    shape: "laptop",
    num: "001",
    title: "Mac & Windows",
    desc: "Desktop helper with native approval prompts, folder rules, private browser sign-ins, and desktop control.",
  },
  {
    shape: "server",
    num: "002",
    title: "Linux",
    desc: "Home servers and workstations with sandboxed commands, automatic updates, and fast transfers up to 10 GiB.",
  },
  {
    shape: "devbox",
    num: "003",
    title: "Private devboxes",
    desc: "Remote cloud VMs and staging machines with no public web address or open network ports.",
  },
];

export function HardwareClouds({ theme }: { theme: LandingTheme }) {
  return (
    <section
      id="uses"
      className="landing-obsidian scroll-mt-6"
      aria-label="Supported machines"
    >
      <div className="landing-inner">
        <h2 className="landing-obsidian-head">
          Your Mac, Windows PC, Linux box, or private devbox.{" "}
          <span className="landing-obsidian-muted">
            Runs as you, never root.
          </span>
        </h2>
        <p className="landing-obsidian-sub">
          Install the helper on as many machines as you like and approve each
          one locally.
        </p>

        <div className="landing-hw-grid">
          {machines.map((machine) => (
            <div key={machine.shape}>
              <div className="landing-hw-canvas-box">
                <PointCloudCanvas shape={machine.shape} theme={theme} />
              </div>
              <div>
                <span className="landing-hw-num">{machine.num}</span>
                <span className="landing-hw-title">{machine.title}</span>
              </div>
              <p className="landing-hw-desc">{machine.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function makeDot(
  nx: number,
  ny: number,
  base: number,
  index: number
): LatticeDot {
  return {
    nx,
    ny,
    base,
    seed: (index * 31 + 17) & 1023,
    ox: 0,
    oy: 0,
    vx: 0,
    vy: 0,
    energy: 0,
  };
}

function inRange(value: number, min: number, max: number): boolean {
  return value >= min && value <= max;
}

function inRect(
  u: number,
  v: number,
  u0: number,
  u1: number,
  v0: number,
  v1: number
): boolean {
  return inRange(u, u0, u1) && inRange(v, v0, v1);
}

function sampleLaptopScreen(x: number, y: number): number {
  const su = (x + 72) / 86;
  const hingeY = 16 - su * 48;
  const screenH = 74;
  const sv = (y - (hingeY - screenH)) / screenH;
  if (!inRect(su, sv, 0, 1, 0, 1)) {
    return -1;
  }
  const onFrame = !inRect(su, sv, 0.065, 0.935, 0.085, 0.915);
  if (!onFrame) {
    return 0;
  }
  return sv < 0.085 || su > 0.935 ? 0.94 : 0.76;
}

function sampleLaptopDeck(x: number, y: number): number {
  const px = x + 72;
  const py = y - 16;
  const det = 86 * 40 - 72 * -48;
  const u = (px * 40 - py * 72) / det;
  const v = (86 * py - -48 * px) / det;
  if (!inRect(u, v, 0, 1, 0, 1)) {
    return 0;
  }
  if (v > 0.9 || u > 0.94 || u < 0.06) {
    return 0.88;
  }
  if (inRect(u, v, 0.34, 0.66, 0.64, 0.88)) {
    return 0.3;
  }
  if (inRect(u, v, 0.1, 0.9, 0.12, 0.56)) {
    const keyRow = Math.abs((((v - 0.12) * 14) % 1) - 0.5) < 0.14;
    return keyRow ? 0.38 : 0.84;
  }
  return 0.58;
}

function sampleLaptop(x: number, y: number): number {
  const screen = sampleLaptopScreen(x, y);
  return screen >= 0 ? screen : sampleLaptopDeck(x, y);
}

function isChevronSlot(bay: number): boolean {
  if (!inRange(bay, 8, 96)) {
    return false;
  }
  return (bay - 8) % 22 < 12;
}

function sampleServerFace(
  x: number,
  y: number,
  ax: number,
  capBottom: number,
  halfW: number
): number {
  const isRight = x >= 0;
  if (ax < halfW - 6 && isChevronSlot(y - capBottom - ax * 0.04)) {
    return isRight ? 0.94 : 0.72;
  }
  if (isRight && inRect(x, y, 26, 36, 40, 50)) {
    return 0.98;
  }
  return isRight ? 0.44 : 0.3;
}

function sampleServer(x: number, y: number): number {
  const halfW = 54;
  const ax = Math.abs(x);
  if (ax > halfW) {
    return 0;
  }
  const topY = -88 + ax * 0.52;
  const botY = 88 - ax * 0.52;
  if (!inRange(y, topY, botY)) {
    return 0;
  }
  const capBottom = -32 - ax * 0.52;
  if (y < capBottom) {
    return 0.42 + (1 - ax / halfW) * 0.14;
  }
  return sampleServerFace(x, y, ax, capBottom, halfW);
}

function sampleDevboxFront(u: number, v: number): number {
  /* Recessed terminal console pane with prompt bar & sealed port indicator. */
  if (inRect(u, v, 0.14, 0.86, 0.16, 0.62)) {
    const promptLine = inRect(u, v, 0.24, 0.66, 0.3, 0.37);
    const secondLine = inRect(u, v, 0.24, 0.54, 0.44, 0.5);
    if (promptLine || secondLine) {
      return 0.96;
    }
    return 0.22;
  }
  /* Sealed drive slot + lock dot along lower chassis lip. */
  if (inRect(u, v, 0.18, 0.6, 0.75, 0.82)) {
    return 0.84;
  }
  if (inRect(u, v, 0.72, 0.84, 0.74, 0.84)) {
    return 0.98;
  }
  return 0.52;
}

function sampleDevbox(x: number, y: number): number {
  /* Isometric sealed VM enclosure: wide cube node with recessed console face. */
  const halfW = 72;
  const ax = Math.abs(x);
  if (ax > halfW) {
    return 0;
  }
  const topY = -66 + ax * 0.5;
  const botY = 74 - ax * 0.5;
  if (!inRange(y, topY, botY)) {
    return 0;
  }
  const capBottom = 6 - ax * 0.5;
  if (y < capBottom) {
    /* Top lid with an inner recessed isolation ring. */
    const u = (x / halfW + (y + 30) / 36) * 0.5;
    const v = (-x / halfW + (y + 30) / 36) * 0.5;
    const ring =
      inRect(u, v, -0.34, 0.34, -0.34, 0.34) &&
      !inRect(u, v, -0.22, 0.22, -0.22, 0.22);
    return ring ? 0.88 : 0.46;
  }
  const faceH = 68;
  const v = (y - capBottom) / faceH;
  if (x >= 0) {
    return sampleDevboxFront(x / halfW, v);
  }
  /* Left shadowed wall with crisp ventilation louvers. */
  const louver = inRange(v, 0.22, 0.74) && Math.floor(v * 18) % 2 === 0;
  return louver && ax < halfW - 10 ? 0.64 : 0.32;
}

function sampleShape(shape: MachineShape, x: number, y: number): number {
  if (shape === "laptop") {
    return sampleLaptop(x, y);
  }
  if (shape === "server") {
    return sampleServer(x, y);
  }
  return sampleDevbox(x, y);
}

function buildLattice(shape: MachineShape): LatticeDot[] {
  const dots: LatticeDot[] = [];
  let idx = 0;
  for (let y = -94; y <= 94; y += CELL) {
    for (let x = -114; x <= 114; x += CELL) {
      const lit = sampleShape(shape, x, y);
      if (lit > 0.08) {
        dots.push(makeDot(x, y, lit, idx));
        idx += 1;
      }
    }
  }
  return dots;
}

function PointCloudCanvas({
  shape,
  theme,
}: {
  shape: MachineShape;
  theme: LandingTheme;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Drives the elastic dot-matrix lattice with sparse ASCII hover morph and ResizeObserver.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }

    const palette = themePalettes[theme];
    const dots = buildLattice(shape);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    const bounds: CanvasBounds = {
      width: 1,
      height: 1,
      scale: 1,
      cx: 0,
      cy: 0,
    };
    const pointer: PointerState = {
      x: -999,
      y: -999,
      vx: 0,
      vy: 0,
      activity: 0,
      hover: false,
      burstX: 0,
      burstY: 0,
      burst: 0,
    };

    let rafId = 0;
    let frame = 0;

    const drawFrame = () => {
      rafId = 0;
      frame += 1;
      ctx.clearRect(0, 0, bounds.width, bounds.height);
      const active = stepAndDrawLattice(
        ctx,
        dots,
        bounds,
        pointer,
        palette,
        frame,
        reducedMotion
      );
      pointer.vx *= 0.72;
      pointer.vy *= 0.72;
      pointer.activity *= 0.84;
      if (pointer.activity < 0.015) {
        pointer.activity = 0;
      }
      pointer.burst *= 0.84;
      if (
        !reducedMotion &&
        (active || pointer.activity > 0 || pointer.burst > 0.04)
      ) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    const wake = () => {
      if (!rafId) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      bounds.width = Math.max(1, rect.width);
      bounds.height = Math.max(1, rect.height);
      bounds.scale = Math.min(bounds.width / 218, bounds.height / 184);
      bounds.cx = bounds.width * 0.5;
      bounds.cy = bounds.height * 0.52;
      canvas.width = Math.round(bounds.width * dpr);
      canvas.height = Math.round(bounds.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawFrame();
    };
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const onMove = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const nx = event.clientX - rect.left;
      const ny = event.clientY - rect.top;
      const dvx = pointer.hover
        ? Math.max(-28, Math.min(28, nx - pointer.x))
        : 0;
      const dvy = pointer.hover
        ? Math.max(-28, Math.min(28, ny - pointer.y))
        : 0;
      const speed = Math.hypot(dvx, dvy);
      pointer.vx = dvx;
      pointer.vy = dvy;
      pointer.activity = Math.min(1, pointer.activity + speed * 0.14);
      pointer.x = nx;
      pointer.y = ny;
      pointer.hover = true;
      wake();
    };
    const onLeave = () => {
      pointer.hover = false;
      pointer.vx = 0;
      pointer.vy = 0;
      pointer.activity = 0;
      wake();
    };
    const onDown = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.burstX = event.clientX - rect.left;
      pointer.burstY = event.clientY - rect.top;
      pointer.burst = 1;
      wake();
    };

    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("pointerdown", onDown);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("pointerdown", onDown);
    };
  }, [shape, theme]);

  return <canvas ref={canvasRef} className="relative z-[2]" />;
}

function applyPointerImpulse(
  dot: LatticeDot,
  rx: number,
  ry: number,
  pointer: PointerState
) {
  if (pointer.hover && pointer.activity > 0.02) {
    const dx = rx - pointer.x;
    const dy = ry - pointer.y;
    const dist = Math.hypot(dx, dy);
    if (dist < HOVER_RADIUS && dist > 0.01) {
      const falloff = (1 - dist / HOVER_RADIUS) ** 1.5;
      const drive = falloff * pointer.activity;
      const nx = dx / dist;
      const ny = dy / dist;
      dot.vx +=
        nx * drive * 1.55 + pointer.vx * falloff * 0.17 - ny * drive * 0.24;
      dot.vy +=
        ny * drive * 1.55 + pointer.vy * falloff * 0.17 + nx * drive * 0.24;
      dot.energy = Math.max(dot.energy, Math.min(1, drive * 1.3));
    }
  }
  if (pointer.burst > 0.05) {
    const dx = rx - pointer.burstX;
    const dy = ry - pointer.burstY;
    const dist = Math.hypot(dx, dy);
    if (dist < BURST_RADIUS && dist > 0.01) {
      const wave = (1 - dist / BURST_RADIUS) * pointer.burst;
      dot.vx += (dx / dist) * wave * 4.2;
      dot.vy += (dy / dist) * wave * 4.2;
      dot.energy = Math.max(dot.energy, Math.min(1, wave * 1.45));
    }
  }
}

function stepDotSpring(dot: LatticeDot): boolean {
  dot.vx = (dot.vx - dot.ox * STIFFNESS) * DAMPING;
  dot.vy = (dot.vy - dot.oy * STIFFNESS) * DAMPING;
  dot.ox += dot.vx;
  dot.oy += dot.vy;
  dot.energy *= 0.93;

  const settled =
    Math.abs(dot.ox) < 0.05 &&
    Math.abs(dot.oy) < 0.05 &&
    Math.abs(dot.vx) < 0.05 &&
    Math.abs(dot.vy) < 0.05 &&
    dot.energy < 0.015;
  if (settled) {
    dot.ox = 0;
    dot.oy = 0;
    dot.vx = 0;
    dot.vy = 0;
    dot.energy = 0;
    return false;
  }
  return true;
}

function dotColor(palette: DotPalette, lit: number, energy: number): string {
  const raw = Math.min(1, lit + energy * 0.52);
  const level = palette.gamma === 1 ? raw : raw ** palette.gamma;
  const r = Math.round(palette.lo[0] + (palette.hi[0] - palette.lo[0]) * level);
  const g = Math.round(palette.lo[1] + (palette.hi[1] - palette.lo[1]) * level);
  const b = Math.round(palette.lo[2] + (palette.hi[2] - palette.lo[2]) * level);
  const alpha = Math.min(1, palette.minAlpha + level * (1 - palette.minAlpha));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function stepAndDrawLattice(
  ctx: CanvasRenderingContext2D,
  dots: LatticeDot[],
  bounds: CanvasBounds,
  pointer: PointerState,
  palette: DotPalette,
  frame: number,
  reducedMotion: boolean
): boolean {
  let anyActive = false;
  const sq = Math.max(1.8, DOT_SIZE * bounds.scale);
  const fontSize = Math.max(5.8, 6.2 * bounds.scale);
  const tickStep = Math.floor(frame * 0.22);

  ctx.font = `600 ${fontSize.toFixed(1)}px "Geist Mono Variable", ui-monospace, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (const dot of dots) {
    const rx = bounds.cx + dot.nx * bounds.scale;
    const ry = bounds.cy + dot.ny * bounds.scale;

    if (!reducedMotion) {
      applyPointerImpulse(dot, rx, ry, pointer);
      if (stepDotSpring(dot)) {
        anyActive = true;
      }
    }

    const sx = rx + dot.ox;
    const sy = ry + dot.oy;
    const disp = Math.hypot(dot.ox, dot.oy);
    ctx.fillStyle = dotColor(palette, dot.base, dot.energy);

    /* Sparse glyph morph preserves the hardware outline without overlapping noise. */
    const morphGlyph =
      !reducedMotion && (dot.seed & 1) === 0 && disp > 2 && dot.energy > 0.24;
    if (morphGlyph) {
      const ch = GLYPHS[(dot.seed + tickStep) % GLYPHS.length]!;
      ctx.fillText(ch, sx, sy);
    } else {
      ctx.fillRect(sx - sq * 0.5, sy - sq * 0.5, sq, sq);
    }
  }
  return anyActive;
}
