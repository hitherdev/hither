/**
 * Paints a dither mask on a canvas at full resolution, exactly as the CSS
 * mask would. A pointer leaves a narrow wake: patches along its path turn
 * the spark color and cool back unevenly, and a few dots lift off the art
 * and drift up like seeds. Nothing animates while idle.
 */
export type Fit = "cover" | "contain";
export type Align = "center" | "right";

const CELL = 4; // CSS pixels per warmable patch
const RADIUS = 26; // wake half-width in CSS pixels
const LEVELS = 8; // blend steps, so patches draw in batches
const MAX_SEEDS = 150; // drifting dots per canvas
const SEED_EVERY = 5; // CSS pixels of pointer travel per new dot

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Seed {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
}
interface State {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  image: HTMLImageElement;
  box: Box;
  ratio: number;
  cols: number;
  rows: number;
  inked: Uint8Array;
  heat: Float32Array;
  cool: Float32Array;
  active: Set<number>;
  seeds: Seed[];
  travel: number;
  base: HTMLCanvasElement;
  spark: HTMLCanvasElement;
  sparkColor: string;
  frame: number;
  last: { x: number; y: number } | null;
}

export function startDitherTrail(
  host: HTMLElement,
  src: string,
  fit: Fit,
  align: Align
) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return null;
  }
  const image = new Image();
  // Match the CSS mask's anonymous CORS request so both reuse the same image.
  image.crossOrigin = "anonymous";
  let state: State | null = null;
  let stopped = false;
  const build = () => {
    if (stopped || !image.naturalWidth) {
      return;
    }
    state = createState(host, canvas, ctx, image, fit, align, state);
    host.dataset.live = "";
  };
  image.addEventListener("load", () => {
    if (stopped) {
      return;
    }
    host.appendChild(canvas);
    build();
  });
  image.src = src;
  const resize = new ResizeObserver(build);
  resize.observe(host);
  const detach = attachPointer(host, () => state);
  return {
    repaint: () => {
      if (state) {
        paintLayers(state, host);
      }
    },
    stop: () => {
      stopped = true;
      resize.disconnect();
      detach();
      if (state) {
        cancelAnimationFrame(state.frame);
      }
      canvas.remove();
      delete host.dataset.live;
    },
  };
}

function createState(
  host: HTMLElement,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  fit: Fit,
  align: Align,
  previous: State | null
): State {
  if (previous) {
    cancelAnimationFrame(previous.frame);
  }
  const width = Math.max(1, host.clientWidth);
  const height = Math.max(1, host.clientHeight);
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const cols = Math.ceil(width / CELL);
  const rows = Math.ceil(height / CELL);
  const box = placeImage(image, width, height, fit, align);
  const cool = new Float32Array(cols * rows);
  // Each patch fades at its own pace, so the wake breaks up like dither.
  for (let i = 0; i < cool.length; i++) {
    cool[i] = 0.955 + Math.random() * 0.03;
  }
  const state: State = {
    canvas,
    ctx,
    image,
    box,
    ratio,
    cols,
    rows,
    inked: findInked(image, box, cols, rows),
    heat: new Float32Array(cols * rows),
    cool,
    active: new Set(),
    seeds: [],
    travel: 0,
    base: document.createElement("canvas"),
    spark: document.createElement("canvas"),
    sparkColor: "",
    frame: 0,
    last: null,
  };
  paintLayers(state, host);
  return state;
}

/** Where the image sits inside the host, like background-size/position. */
function placeImage(
  image: HTMLImageElement,
  width: number,
  height: number,
  fit: Fit,
  align: Align
): Box {
  const pick = fit === "cover" ? Math.max : Math.min;
  const scale = pick(width / image.naturalWidth, height / image.naturalHeight);
  const w = image.naturalWidth * scale;
  const h = image.naturalHeight * scale;
  const x = align === "right" ? width - w : (width - w) / 2;
  return { x, y: (height - h) / 2, width: w, height: h };
}

/** Marks patches that contain any ink, so empty space never warms. */
function findInked(
  image: HTMLImageElement,
  box: Box,
  cols: number,
  rows: number
): Uint8Array {
  const sample = document.createElement("canvas");
  sample.width = cols;
  sample.height = rows;
  const sctx = sample.getContext("2d", { willReadFrequently: true })!;
  sctx.drawImage(
    image,
    box.x / CELL,
    box.y / CELL,
    box.width / CELL,
    box.height / CELL
  );
  const pixels = sctx.getImageData(0, 0, cols, rows).data;
  const inked = new Uint8Array(cols * rows);
  for (let i = 0; i < inked.length; i++) {
    inked[i] = (pixels[i * 4 + 3] ?? 0) > 8 ? 1 : 0;
  }
  return inked;
}

/** Renders the mask twice: once in the art color, once in the spark color. */
function paintLayers(state: State, host: HTMLElement) {
  const style = getComputedStyle(host);
  state.sparkColor = style.getPropertyValue("--spark").trim() || "#dc9a17";
  paintMask(state, state.base, style.getPropertyValue("--art").trim());
  paintMask(state, state.spark, state.sparkColor);
  draw(state);
}

function paintMask(state: State, layer: HTMLCanvasElement, color: string) {
  const { canvas, box, ratio } = state;
  layer.width = canvas.width;
  layer.height = canvas.height;
  const lctx = layer.getContext("2d")!;
  lctx.imageSmoothingEnabled = false;
  lctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  lctx.drawImage(state.image, box.x, box.y, box.width, box.height);
  lctx.globalCompositeOperation = "source-in";
  lctx.fillStyle = color || "#2f5b86";
  lctx.fillRect(0, 0, canvas.width, canvas.height);
}

function attachPointer(host: HTMLElement, current: () => State | null) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return () => {};
  }
  const move = (event: PointerEvent) => {
    const state = current();
    if (!state) {
      return;
    }
    const rect = host.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (event.type === "pointerdown") {
      burst(state, x, y);
    }
    warmAlong(state, x, y);
    wake(state);
  };
  const leave = () => {
    const state = current();
    if (state) {
      state.last = null;
    }
  };
  host.addEventListener("pointermove", move);
  host.addEventListener("pointerdown", move);
  host.addEventListener("pointerleave", leave);
  return () => {
    host.removeEventListener("pointermove", move);
    host.removeEventListener("pointerdown", move);
    host.removeEventListener("pointerleave", leave);
  };
}

/** Warms patches and drops seeds along the path since the last position. */
function warmAlong(state: State, x: number, y: number) {
  const from = state.last ?? { x, y };
  const distance = Math.hypot(x - from.x, y - from.y);
  const steps = Math.max(1, Math.ceil(distance / 6));
  for (let s = 1; s <= steps; s++) {
    const px = from.x + ((x - from.x) * s) / steps;
    const py = from.y + ((y - from.y) * s) / steps;
    warm(state, px, py);
    state.travel += distance / steps;
    if (state.travel >= SEED_EVERY) {
      state.travel = 0;
      seed(state, px, py, (x - from.x) / steps, (y - from.y) / steps);
    }
  }
  state.last = { x, y };
}

function warm(state: State, x: number, y: number) {
  const { cols, rows, inked } = state;
  const reach = RADIUS / CELL;
  const cx = x / CELL;
  const cy = y / CELL;
  const top = Math.max(0, Math.floor(cy - reach));
  const bottom = Math.min(rows - 1, Math.ceil(cy + reach));
  const left = Math.max(0, Math.floor(cx - reach));
  const right = Math.min(cols - 1, Math.ceil(cx + reach));
  for (let row = top; row <= bottom; row++) {
    for (let col = left; col <= right; col++) {
      const index = row * cols + col;
      const falloff = 1 - Math.hypot(col + 0.5 - cx, row + 0.5 - cy) / reach;
      if (!inked[index] || falloff <= 0) {
        continue;
      }
      // Ragged edge: outer patches catch only some of the time.
      if (falloff < 0.45 && Math.random() > falloff * 2) {
        continue;
      }
      state.heat[index] = Math.max(
        state.heat[index] ?? 0,
        Math.min(1, falloff * 1.6)
      );
      state.active.add(index);
    }
  }
}

/** Lifts one inked dot near (x, y) off the art. */
function seed(state: State, x: number, y: number, dx: number, dy: number) {
  if (state.seeds.length >= MAX_SEEDS) {
    return;
  }
  const sx = x + (Math.random() - 0.5) * RADIUS * 1.4;
  const sy = y + (Math.random() - 0.5) * RADIUS * 1.4;
  const col = Math.floor(sx / CELL);
  const row = Math.floor(sy / CELL);
  if (col < 0 || row < 0 || col >= state.cols || row >= state.rows) {
    return;
  }
  if (!state.inked[row * state.cols + col]) {
    return;
  }
  state.seeds.push({
    x: sx,
    y: sy,
    vx: dx * 0.08 + (Math.random() - 0.5) * 0.5,
    vy: dy * 0.08 - 0.3 - Math.random() * 0.5,
    age: 0,
    life: 50 + Math.random() * 60,
    size: Math.random() < 0.35 ? 3 : 2,
  });
}

/** A tap scatters a small handful of seeds. */
function burst(state: State, x: number, y: number) {
  for (let i = 0; i < 24; i++) {
    const angle = Math.random() * Math.PI * 2;
    seed(state, x, y, Math.cos(angle) * 14, Math.sin(angle) * 14);
  }
}

function wake(state: State) {
  if (!state.frame) {
    state.frame = requestAnimationFrame(() => {
      tick(state);
    });
  }
}

function tick(state: State) {
  state.frame = 0;
  for (const index of state.active) {
    const cooled = (state.heat[index] ?? 0) * (state.cool[index] ?? 0);
    if (cooled < 0.03) {
      state.heat[index] = 0;
      state.active.delete(index);
    } else {
      state.heat[index] = cooled;
    }
  }
  state.seeds = state.seeds.filter((s) => {
    s.age += 1;
    s.vy -= 0.012; // seeds rise
    s.vx += Math.sin((s.age + s.life) * 0.15) * 0.04; // and sway
    s.x += s.vx;
    s.y += s.vy;
    return s.age < s.life;
  });
  draw(state);
  if (state.active.size || state.seeds.length) {
    wake(state);
  }
}

/** Art layer, then warm patches faded toward the spark layer, then seeds. */
function draw(state: State) {
  const { ctx, canvas, cols, ratio } = state;
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(state.base, 0, 0);
  const batches: number[][] = Array.from({ length: LEVELS }, () => []);
  for (const index of state.active) {
    const level = Math.min(
      LEVELS - 1,
      Math.floor((state.heat[index] ?? 0) * LEVELS)
    );
    batches[level]?.push(index);
  }
  const size = CELL * ratio;
  for (const [level, cells] of batches.entries()) {
    ctx.globalAlpha = (level + 1) / LEVELS;
    for (const index of cells) {
      const x = (index % cols) * size;
      const y = Math.floor(index / cols) * size;
      ctx.drawImage(state.spark, x, y, size, size, x, y, size, size);
    }
  }
  drawSeeds(state);
  ctx.globalAlpha = 1;
}

function drawSeeds(state: State) {
  const { ctx, ratio } = state;
  ctx.fillStyle = state.sparkColor;
  for (const s of state.seeds) {
    const t = s.age / s.life;
    ctx.globalAlpha = t < 0.15 ? t / 0.15 : 1 - (t - 0.15) / 0.85;
    // Snap to a 2px grid so seeds stay pixel-crisp like the dither.
    const x = Math.round(s.x / 2) * 2 * ratio;
    const y = Math.round(s.y / 2) * 2 * ratio;
    ctx.fillRect(x, y, s.size * ratio, s.size * ratio);
  }
}
