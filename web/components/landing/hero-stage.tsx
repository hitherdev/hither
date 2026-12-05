import { useCallback, useEffect, useRef, useState } from "react";

import { AppLogo, appCatalog } from "../ai-picker";
import type { AppIcon } from "../ai-picker";

export type LandingTheme = "paper" | "dark";

interface AgentLane {
  id: string;
  label: string;
  icon: AppIcon;
  topPct: number;
}

const relayAgents: AgentLane[] = [
  { id: "claude", label: "Claude", icon: appCatalog[0]!.icon, topPct: 16 },
  { id: "chatgpt", label: "ChatGPT", icon: appCatalog[1]!.icon, topPct: 33 },
  { id: "codex", label: "Codex", icon: appCatalog[7]!.icon, topPct: 50 },
  { id: "gemini", label: "Gemini", icon: appCatalog[2]!.icon, topPct: 67 },
  { id: "cursor", label: "Cursor", icon: appCatalog[9]!.icon, topPct: 84 },
];

interface Point2D {
  x: number;
  y: number;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface IsoCell {
  x: number;
  y: number;
  h: number;
}

interface RelayPacket {
  lane: number;
  outLane: number;
  t: number;
  speed: number;
  kind: "accent" | "spark";
}

interface MatrixWave {
  originU: number;
  originV: number;
  radius: number;
  strength: number;
  kind: "accent" | "spark";
}

interface RelayPalette {
  ink: string;
  inkSoft: string;
  rule: string;
  accent: string;
  spark: string;
}

interface StageGeometry {
  broker: Box;
  gridOrigin: Point2D;
  gridScale: number;
  cells: IsoCell[];
  chipRight: number;
}

interface CanvasRuntime {
  packets: RelayPacket[];
  waves: MatrixWave[];
  cellGlow: Float32Array;
  cellSpark: Float32Array;
  laneActivity: Float32Array;
  outActivity: Float32Array;
  hoveredLane: number;
  mouse: { x: number; y: number; active: boolean };
}

const GRID_COLS = 5;
const GRID_ROWS = 4;
const CELL_COUNT = GRID_COLS * GRID_ROWS;
const CELL_HEIGHTS = [
  14, 22, 18, 12, 10, 20, 32, 26, 18, 14, 16, 28, 38, 24, 16, 12, 18, 22, 16,
  12,
];
const TARGET_CELLS = [2, 7, 12, 17];
const DOT_COLS = 11;
const DOT_ROWS = 28;
const TOWER_RATIO = 716 / 360;

/* Normalized coordinates on public/art/broker/tower.webp (360x716). */
const BROKER_IN_PORTS: Point2D[] = [
  { x: 0.104, y: 0.248 },
  { x: 0.104, y: 0.328 },
  { x: 0.104, y: 0.408 },
  { x: 0.104, y: 0.488 },
  { x: 0.104, y: 0.568 },
];
const BROKER_OUT_PORT: Point2D = { x: 0.878, y: 0.305 };

/* Recessed dark display quad on tower.webp for the pulsing dot matrix. */
const MATRIX_TL: Point2D = { x: 0.195, y: 0.216 };
const MATRIX_TR: Point2D = { x: 0.456, y: 0.274 };
const MATRIX_BR: Point2D = { x: 0.456, y: 0.866 };
const MATRIX_BL: Point2D = { x: 0.195, y: 0.808 };

export function HeroStage({ theme }: { theme: LandingTheme | null }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const dispatchRef = useRef<((lane?: number) => void) | null>(null);
  const hoverRef = useRef<((lane: number) => void) | null>(null);
  const [pulsedLane, setPulsedLane] = useState<number | null>(null);

  const fireLane = useCallback((lane: number) => {
    dispatchRef.current?.(lane);
    setPulsedLane(lane);
    window.setTimeout(() => {
      setPulsedLane((prev) => (prev === lane ? null : prev));
    }, 380);
  }, []);

  return (
    <div ref={stageRef} className="landing-stage-canvas-layer">
      <RelayCanvas
        stageRef={stageRef}
        dispatchRef={dispatchRef}
        hoverRef={hoverRef}
        theme={theme}
      />
      {relayAgents.map((agent, index) => (
        <button
          key={agent.id}
          type="button"
          className="landing-relay-chip"
          aria-label={agent.label}
          data-pulse={pulsedLane === index}
          style={{ top: `${agent.topPct}%` }}
          onPointerEnter={() => {
            hoverRef.current?.(index);
          }}
          onPointerLeave={() => {
            hoverRef.current?.(-1);
          }}
          onClick={() => {
            fireLane(index);
          }}
        >
          <AppLogo icon={agent.icon} className="size-3.5" />
          <span className="landing-relay-chip-label">{agent.label}</span>
        </button>
      ))}
    </div>
  );
}

function readPalette(el: HTMLElement): RelayPalette {
  const style = getComputedStyle(el);
  const read = (name: string, fallback: string) =>
    style.getPropertyValue(name).trim() || fallback;
  return {
    ink: read("--ink", "#ece6d4"),
    inkSoft: read("--ink-soft", "#a6a493"),
    rule: read("--rule", "#33372d"),
    accent: read("--accent", "#8db2da"),
    spark: read("--mark-accent", "#f2c14e"),
  };
}

function boxPoint(box: Box, pt: Point2D): Point2D {
  return { x: box.x + pt.x * box.w, y: box.y + pt.y * box.h };
}

function bilerp(
  tl: Point2D,
  tr: Point2D,
  br: Point2D,
  bl: Point2D,
  u: number,
  v: number
): Point2D {
  const topX = tl.x + (tr.x - tl.x) * u;
  const topY = tl.y + (tr.y - tl.y) * u;
  const botX = bl.x + (br.x - bl.x) * u;
  const botY = bl.y + (br.y - bl.y) * u;
  return { x: topX + (botX - topX) * v, y: topY + (botY - topY) * v };
}

function buildCells(origin: Point2D, scale: number): IsoCell[] {
  const cells: IsoCell[] = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const idx = r * GRID_COLS + c;
      cells.push({
        x: origin.x + (c - r) * 21.5 * scale,
        y: origin.y + (c + r) * 11.4 * scale,
        h: (CELL_HEIGHTS[idx] ?? 16) * scale,
      });
    }
  }
  return cells;
}

function computeGeometry(
  width: number,
  height: number,
  chipRight: number
): StageGeometry {
  const compact = width < 640;
  const brokerH = compact
    ? Math.min(205, height * 0.66)
    : Math.min(248, height * 0.78);
  const brokerW = brokerH / TOWER_RATIO;
  const brokerCx = width * (compact ? 0.44 : 0.43);
  const brokerCy = height * 0.48;

  const gridScale = compact
    ? 0.76
    : Math.min(1.16, Math.max(0.95, width / 840));
  const gridOrigin: Point2D = {
    x: width * (compact ? 0.78 : 0.77),
    y: height * (compact ? 0.46 : 0.43),
  };

  return {
    chipRight,
    broker: {
      x: brokerCx - brokerW * 0.5,
      y: brokerCy - brokerH * 0.5,
      w: brokerW,
      h: brokerH,
    },
    gridOrigin,
    gridScale,
    cells: buildCells(gridOrigin, gridScale),
  };
}

function cubicPoint(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  u: number
): Point2D {
  const mu = 1 - u;
  const mu2 = mu * mu;
  const u2 = u * u;
  return {
    x:
      mu2 * mu * p0.x + 3 * mu2 * u * p1.x + 3 * mu * u2 * p2.x + u2 * u * p3.x,
    y:
      mu2 * mu * p0.y + 3 * mu2 * u * p1.y + 3 * mu * u2 * p2.y + u2 * u * p3.y,
  };
}

function leftCablePoints(
  lane: number,
  height: number,
  geo: StageGeometry
): [Point2D, Point2D, Point2D, Point2D] {
  const startX = geo.chipRight;
  const y0 = (relayAgents[lane]!.topPct / 100) * height;
  const port = boxPoint(geo.broker, BROKER_IN_PORTS[lane]!);
  const span = Math.max(24, port.x - startX);
  return [
    { x: startX, y: y0 },
    { x: startX + span * 0.48, y: y0 },
    { x: port.x - span * 0.4, y: port.y },
    port,
  ];
}

function rightCablePoints(
  outLane: number,
  geo: StageGeometry
): [Point2D, Point2D, Point2D, Point2D] {
  const start = boxPoint(geo.broker, BROKER_OUT_PORT);
  const target = geo.cells[TARGET_CELLS[outLane]!]!;
  const end: Point2D = { x: target.x, y: target.y - target.h - 6 };
  const span = Math.max(36, end.x - start.x);
  const arcLift = (outLane - 1.5) * 14;
  return [
    start,
    { x: start.x + span * 0.44, y: start.y + arcLift },
    { x: end.x - span * 0.42, y: end.y - 10 },
    end,
  ];
}

function drawLeftCables(
  ctx: CanvasRenderingContext2D,
  height: number,
  geo: StageGeometry,
  runtime: CanvasRuntime,
  palette: RelayPalette
) {
  for (let i = 0; i < relayAgents.length; i++) {
    const [p0, p1, p2, p3] = leftCablePoints(i, height, geo);
    const active = runtime.hoveredLane === i;
    const pulse = runtime.laneActivity[i] ?? 0;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
    ctx.strokeStyle = active || pulse > 0.2 ? palette.accent : palette.rule;
    ctx.globalAlpha = active ? 0.85 : 0.6 + pulse * 0.3;
    ctx.lineWidth = active ? 1.5 : 1.1;
    ctx.stroke();

    ctx.fillStyle = active || pulse > 0.2 ? palette.accent : palette.inkSoft;
    ctx.beginPath();
    ctx.arc(p3.x, p3.y, 1.8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawRightCables(
  ctx: CanvasRenderingContext2D,
  geo: StageGeometry,
  runtime: CanvasRuntime,
  palette: RelayPalette
) {
  const start = boxPoint(geo.broker, BROKER_OUT_PORT);
  for (let j = 0; j < TARGET_CELLS.length; j++) {
    const [p0, p1, p2, p3] = rightCablePoints(j, geo);
    const glow = runtime.outActivity[j] ?? 0;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
    ctx.strokeStyle = palette.accent;
    ctx.globalAlpha = 0.26 + glow * 0.56;
    ctx.lineWidth = 1.2 + glow * 0.6;
    ctx.stroke();
  }
  ctx.globalAlpha = 0.85;
  ctx.fillStyle = palette.accent;
  ctx.beginPath();
  ctx.arc(start.x, start.y, 2.1, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
}

function dotEnergy(
  u: number,
  v: number,
  frame: number,
  waves: MatrixWave[],
  hoveredLane: number
): { level: number; spark: number } {
  const drift =
    Math.sin(u * 6.5 - frame * 0.032 + v * 4) * 0.14 +
    Math.cos(v * 9.5 + frame * 0.024) * 0.12;
  let level = Math.max(0, 0.1 + drift);
  let spark = 0;

  if (hoveredLane >= 0) {
    const laneV = (hoveredLane + 0.5) / relayAgents.length;
    const dLane = Math.abs(v - laneV);
    if (dLane < 0.16) {
      level = Math.max(level, (1 - dLane / 0.16) * 0.72);
    }
  }

  for (const wave of waves) {
    const dist = Math.hypot(
      (u - wave.originU) * 0.9,
      (v - wave.originV) * 1.45
    );
    const band = Math.exp(-(((dist - wave.radius) * 5.5) ** 2));
    const hit = band * wave.strength;
    if (wave.kind === "spark") {
      spark = Math.max(spark, hit);
    } else {
      level = Math.max(level, hit);
    }
  }
  return { level: Math.min(1, level), spark: Math.min(1, spark) };
}

function drawBrokerMatrix(
  ctx: CanvasRenderingContext2D,
  broker: Box,
  frame: number,
  runtime: CanvasRuntime
) {
  const tl = boxPoint(broker, MATRIX_TL);
  const tr = boxPoint(broker, MATRIX_TR);
  const br = boxPoint(broker, MATRIX_BR);
  const bl = boxPoint(broker, MATRIX_BL);
  const scale = broker.h / 240;

  for (let row = 0; row < DOT_ROWS; row++) {
    const v = row / (DOT_ROWS - 1);
    for (let col = 0; col < DOT_COLS; col++) {
      const u = col / (DOT_COLS - 1);
      const pt = bilerp(tl, tr, br, bl, u, v);
      const { level, spark } = dotEnergy(
        u,
        v,
        frame,
        runtime.waves,
        runtime.hoveredLane
      );
      const peak = Math.max(level, spark);
      const sz = (1.35 + peak * 1.35) * scale;

      if (spark > 0.28 && spark >= level) {
        ctx.fillStyle = "#f2c14e";
        ctx.globalAlpha = 0.55 + spark * 0.45;
      } else if (level > 0.24) {
        ctx.fillStyle = "#7db4eb";
        ctx.globalAlpha = 0.45 + level * 0.55;
      } else {
        ctx.fillStyle = "#373d36";
        ctx.globalAlpha = 0.72;
      }
      ctx.fillRect(pt.x - sz * 0.5, pt.y - sz * 0.5, sz, sz);
    }
  }
  ctx.globalAlpha = 1;
}

function drawDeviceHalo(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  theme: LandingTheme
) {
  if (theme === "paper") {
    return;
  }
  const grad = ctx.createRadialGradient(cx, cy, radius * 0.14, cx, cy, radius);
  grad.addColorStop(0, "rgba(20, 22, 17, 0.85)");
  grad.addColorStop(0.6, "rgba(20, 22, 17, 0.44)");
  grad.addColorStop(1, "rgba(20, 22, 17, 0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();
}

function drawStageCaption(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  palette: RelayPalette,
  theme: LandingTheme
) {
  ctx.save();
  ctx.fillStyle = palette.ink;
  ctx.globalAlpha = 0.84;
  if (theme !== "paper") {
    ctx.shadowColor = "rgba(20, 22, 17, 0.95)";
    ctx.shadowBlur = 8;
  }
  ctx.font = '500 10px "Geist Mono Variable", ui-monospace, monospace';
  ctx.textAlign = "center";
  ctx.fillText(text, x, y);
  ctx.restore();
}

function drawBrokerUnit(
  ctx: CanvasRenderingContext2D,
  height: number,
  frame: number,
  geo: StageGeometry,
  brokerImg: HTMLImageElement,
  runtime: CanvasRuntime,
  palette: RelayPalette,
  theme: LandingTheme
) {
  const { broker } = geo;
  drawDeviceHalo(
    ctx,
    broker.x + broker.w * 0.5,
    broker.y + broker.h * 0.54,
    Math.max(broker.w, broker.h) * 0.68,
    theme
  );
  if (brokerImg.complete && brokerImg.naturalWidth > 0) {
    ctx.drawImage(brokerImg, broker.x, broker.y, broker.w, broker.h);
  }
  drawBrokerMatrix(ctx, broker, frame, runtime);
  drawStageCaption(
    ctx,
    "hither",
    broker.x + broker.w * 0.5,
    height - 14,
    palette,
    theme
  );
}

function drawPolygon(
  ctx: CanvasRenderingContext2D,
  pts: [number, number][],
  fill: string,
  stroke: string
) {
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i]![0], pts[i]![1]);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 0.9;
  ctx.stroke();
}

function drawIsoBox(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  sx: number,
  sy: number,
  sz: number,
  fills: [string, string, string],
  stroke: string
) {
  const top: [number, number][] = [
    [cx, cy - sz - sy],
    [cx + sx, cy - sz],
    [cx, cy - sz + sy],
    [cx - sx, cy - sz],
  ];
  const left: [number, number][] = [
    [cx - sx, cy - sz],
    [cx, cy - sz + sy],
    [cx, cy + sy],
    [cx - sx, cy],
  ];
  const right: [number, number][] = [
    [cx, cy - sz + sy],
    [cx + sx, cy - sz],
    [cx + sx, cy],
    [cx, cy + sy],
  ];
  drawPolygon(ctx, left, fills[1], stroke);
  drawPolygon(ctx, right, fills[2], stroke);
  drawPolygon(ctx, top, fills[0], stroke);
}

interface PrismPalette {
  base: [string, string, string];
  baseStroke: string;
  accent: [string, string, string];
  accentStroke: string;
  spark: [string, string, string];
  sparkStroke: string;
}

const PRISM_PALETTES: Record<LandingTheme, PrismPalette> = {
  paper: {
    base: ["#faf7ee", "#efe9d6", "#ded5bc"],
    baseStroke: "#9d9886",
    accent: [
      "rgba(88, 136, 192, 0.92)",
      "rgba(47, 91, 134, 0.92)",
      "rgba(31, 65, 102, 0.94)",
    ],
    accentStroke: "#79a8d8",
    spark: [
      "rgba(238, 180, 56, 0.94)",
      "rgba(200, 138, 18, 0.92)",
      "rgba(154, 102, 12, 0.94)",
    ],
    sparkStroke: "#f5d37e",
  },
  dark: {
    base: ["#262b22", "#1b1f18", "#131611"],
    baseStroke: "#3c4235",
    accent: [
      "rgba(148, 192, 238, 0.9)",
      "rgba(86, 134, 188, 0.88)",
      "rgba(52, 92, 138, 0.92)",
    ],
    accentStroke: "#b8d7f8",
    spark: [
      "rgba(246, 206, 104, 0.94)",
      "rgba(216, 164, 48, 0.9)",
      "rgba(162, 118, 24, 0.92)",
    ],
    sparkStroke: "#ffe39e",
  },
};

function resolvePrismStyle(
  prism: PrismPalette,
  glow: number,
  spark: number
): { fills: [string, string, string]; stroke: string } {
  if (spark > 0.22 && spark >= glow) {
    return { fills: prism.spark, stroke: prism.sparkStroke };
  }
  if (glow > 0.14) {
    return { fills: prism.accent, stroke: prism.accentStroke };
  }
  return { fills: prism.base, stroke: prism.baseStroke };
}

function drawMachineMatrix(
  ctx: CanvasRenderingContext2D,
  height: number,
  geo: StageGeometry,
  runtime: CanvasRuntime,
  palette: RelayPalette,
  theme: LandingTheme
) {
  const prism = PRISM_PALETTES[theme];
  const scale = geo.gridScale;
  drawDeviceHalo(
    ctx,
    geo.gridOrigin.x + 8 * scale,
    geo.gridOrigin.y + 34 * scale,
    132 * scale,
    theme
  );

  for (let i = 0; i < geo.cells.length; i++) {
    const pos = geo.cells[i]!;
    const hovered =
      runtime.mouse.active &&
      Math.hypot(
        runtime.mouse.x - pos.x,
        runtime.mouse.y - (pos.y - pos.h * 0.45)
      ) <
        52 * scale;
    const rawGlow = hovered
      ? Math.min(1, (runtime.cellGlow[i] ?? 0) + 0.16)
      : (runtime.cellGlow[i] ?? 0);
    const g = rawGlow * 0.962;
    const sp = (runtime.cellSpark[i] ?? 0) * 0.955;
    runtime.cellGlow[i] = g;
    runtime.cellSpark[i] = sp;

    const style = resolvePrismStyle(prism, g, sp);
    drawIsoBox(
      ctx,
      pos.x,
      pos.y,
      15.8 * scale,
      8.4 * scale,
      pos.h + (g * 7 + sp * 9) * scale,
      style.fills,
      style.stroke
    );
  }

  drawStageCaption(
    ctx,
    "your machine",
    geo.gridOrigin.x + 10 * scale,
    height - 14,
    palette,
    theme
  );
}

function drawPacketDiamond(
  ctx: CanvasRenderingContext2D,
  pt: Point2D,
  color: string
) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(pt.x, pt.y - 4);
  ctx.lineTo(pt.x + 7, pt.y);
  ctx.lineTo(pt.x, pt.y + 4);
  ctx.lineTo(pt.x - 7, pt.y);
  ctx.closePath();
  ctx.fill();
}

function drawTravelingPacket(
  ctx: CanvasRenderingContext2D,
  packet: RelayPacket,
  height: number,
  geo: StageGeometry,
  palette: RelayPalette
) {
  if (packet.t >= 0.42 && packet.t < 0.58) {
    return;
  }
  const color = packet.kind === "spark" ? palette.spark : palette.accent;
  const cable =
    packet.t < 0.42
      ? leftCablePoints(packet.lane, height, geo)
      : rightCablePoints(packet.outLane, geo);
  const u = packet.t < 0.42 ? packet.t / 0.42 : (packet.t - 0.58) / 0.42;
  drawPacketDiamond(ctx, cubicPoint(...cable, u), color);
}

function landPacket(packet: RelayPacket, runtime: CanvasRuntime) {
  const targetIdx = TARGET_CELLS[packet.outLane]!;
  const buf = packet.kind === "spark" ? runtime.cellSpark : runtime.cellGlow;
  buf[targetIdx] = 1;
  for (const offset of [-1, 1, -GRID_COLS, GRID_COLS]) {
    const neighbor = targetIdx + offset;
    if (neighbor >= 0 && neighbor < CELL_COUNT) {
      buf[neighbor] = Math.max(buf[neighbor] ?? 0, 0.52);
    }
  }
}

function stepPackets(
  ctx: CanvasRenderingContext2D,
  height: number,
  geo: StageGeometry,
  runtime: CanvasRuntime,
  palette: RelayPalette,
  reducedMotion: boolean
) {
  for (let i = runtime.packets.length - 1; i >= 0; i--) {
    const packet = runtime.packets[i]!;
    const before = packet.t;
    if (!reducedMotion) {
      packet.t += packet.speed;
    }

    if (before < 0.42 && packet.t >= 0.42) {
      runtime.laneActivity[packet.lane] = 1;
      runtime.waves.push({
        originU: 0,
        originV: (packet.lane + 0.45) / relayAgents.length,
        radius: 0,
        strength: 1.05,
        kind: packet.kind,
      });
    }
    if (before < 0.58 && packet.t >= 0.58) {
      runtime.outActivity[packet.outLane] = 1;
    }
    if (packet.t >= 1) {
      landPacket(packet, runtime);
      runtime.packets.splice(i, 1);
      continue;
    }
    drawTravelingPacket(ctx, packet, height, geo, palette);
  }
}

function decayRuntime(runtime: CanvasRuntime) {
  for (let i = 0; i < runtime.laneActivity.length; i++) {
    runtime.laneActivity[i] = (runtime.laneActivity[i] ?? 0) * 0.96;
  }
  for (let i = 0; i < runtime.outActivity.length; i++) {
    runtime.outActivity[i] = (runtime.outActivity[i] ?? 0) * 0.95;
  }
  for (let i = runtime.waves.length - 1; i >= 0; i--) {
    const wave = runtime.waves[i]!;
    wave.radius += 0.022;
    wave.strength *= 0.962;
    if (wave.strength < 0.04 || wave.radius > 1.8) {
      runtime.waves.splice(i, 1);
    }
  }
}

function RelayCanvas({
  stageRef,
  dispatchRef,
  hoverRef,
  theme,
}: {
  stageRef: React.RefObject<HTMLDivElement | null>;
  dispatchRef: React.RefObject<((lane?: number) => void) | null>;
  hoverRef: React.RefObject<((lane: number) => void) | null>;
  theme: LandingTheme | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Drives the imperative isometric hardware relay canvas and ResizeObserver.
  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage || !theme) {
      return;
    }
    const ctx = canvas.getContext("2d");
    const firstChip = stage.querySelector<HTMLButtonElement>(
      ".landing-relay-chip"
    );
    if (!ctx || !firstChip) {
      return;
    }

    let width = 1;
    let height = 1;
    let chipRight = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const palette = readPalette(canvas);

    const brokerImg = new Image();
    brokerImg.src =
      theme === "paper"
        ? "/art/broker/tower-light.webp"
        : "/art/broker/tower.webp";

    const cellGlow = new Float32Array(CELL_COUNT);
    const cellSpark = new Float32Array(CELL_COUNT);
    cellGlow[6] = 0.85;
    cellGlow[12] = 0.95;
    cellSpark[7] = 0.88;

    const runtime: CanvasRuntime = {
      packets: [],
      waves: [
        {
          originU: 0,
          originV: 0.35,
          radius: 0.42,
          strength: 0.85,
          kind: "accent",
        },
      ],
      cellGlow,
      cellSpark,
      laneActivity: new Float32Array(relayAgents.length),
      outActivity: new Float32Array(TARGET_CELLS.length),
      hoveredLane: -1,
      mouse: { x: -999, y: -999, active: false },
    };

    const spawnPacket = (lane?: number, kind?: "accent" | "spark") => {
      const chosenLane = lane ?? Math.floor(Math.random() * relayAgents.length);
      runtime.packets.push({
        lane: chosenLane,
        outLane: Math.floor(Math.random() * TARGET_CELLS.length),
        t: 0,
        speed: 0.0054 + Math.random() * 0.0024,
        kind: kind ?? (Math.random() < 0.32 ? "spark" : "accent"),
      });
    };

    for (let i = 0; i < 5; i++) {
      spawnPacket(i % relayAgents.length);
      runtime.packets[i]!.t = i * 0.19;
    }

    dispatchRef.current = (lane?: number) => {
      spawnPacket(lane, "spark");
      spawnPacket(lane, "accent");
    };
    hoverRef.current = (lane: number) => {
      runtime.hoveredLane = lane;
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      chipRight = firstChip.offsetLeft + firstChip.offsetWidth;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const onMove = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      runtime.mouse.x = event.clientX - rect.left;
      runtime.mouse.y = event.clientY - rect.top;
      runtime.mouse.active = true;
    };
    const onLeave = () => {
      runtime.mouse.active = false;
    };
    const onClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("button")) {
        return;
      }
      spawnPacket(undefined, "spark");
      spawnPacket(undefined, "accent");
    };

    stage.addEventListener("pointermove", onMove);
    stage.addEventListener("pointerleave", onLeave);
    stage.addEventListener("click", onClick);

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    let rafId = 0;
    let frame = 0;

    const tick = () => {
      frame += 1;
      ctx.clearRect(0, 0, width, height);
      const geo = computeGeometry(width, height, chipRight);
      decayRuntime(runtime);

      drawLeftCables(ctx, height, geo, runtime, palette);
      drawRightCables(ctx, geo, runtime, palette);
      drawBrokerUnit(
        ctx,
        height,
        frame,
        geo,
        brokerImg,
        runtime,
        palette,
        theme
      );
      drawMachineMatrix(ctx, height, geo, runtime, palette, theme);

      if (!reducedMotion && frame % 44 === 0 && runtime.packets.length < 8) {
        spawnPacket();
      }
      stepPackets(ctx, height, geo, runtime, palette, reducedMotion);

      if (!reducedMotion) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const redrawOnce = () => {
      if (reducedMotion) {
        tick();
      }
    };
    brokerImg.addEventListener("load", redrawOnce);

    tick();

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      brokerImg.removeEventListener("load", redrawOnce);
      stage.removeEventListener("pointermove", onMove);
      stage.removeEventListener("pointerleave", onLeave);
      stage.removeEventListener("click", onClick);
      dispatchRef.current = null;
      hoverRef.current = null;
    };
  }, [stageRef, dispatchRef, hoverRef, theme]);

  return <canvas ref={canvasRef} className="landing-relay-canvas" />;
}
