export const CLUSTER_COLORS = [
  "#4DA3FF", "#2DD4BF", "#F59E0B", "#F472B6", "#A78BFA", "#FB7185",
  "#34D399", "#38BDF8", "#FBBF24", "#C084FC", "#60A5FA", "#F87171",
  "#22D3EE", "#818CF8", "#4ADE80", "#E879F9",
];

const TAU = 2 * Math.PI;
const mix = (a, b, t) => a + (b - a) * t;
const integer = new Intl.NumberFormat("zh-CN");

function circleSamples(pointAt) {
  return Array.from({ length: 65 }, (_, i) => pointAt(i * TAU / 64));
}

const gridLines = [
  ...[-2, -1, 0, 1, 2].map((n) => {
    const lat = n * Math.PI / 6;
    return circleSamples((lon) => [
      Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon),
    ]);
  }),
  ...Array.from({ length: 6 }, (_, i) => {
    const lon = i * Math.PI / 6;
    return circleSamples((angle) => [
      Math.sin(angle) * Math.cos(lon), Math.cos(angle), Math.sin(angle) * Math.sin(lon),
    ]);
  }),
];

// The cameras share the same rotated points, depth order and grid for both models.
export function projectScene(points, yaw, pitch) {
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
  const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
  function rotate(x, y, z) {
    const z1 = -x * sinY + z * cosY;
    const depth = y * sinP + z1 * cosP;
    const perspective = 2.9 / (2.9 - depth * 0.55);
    return { x: (x * cosY + z * sinY) * perspective, y: (y * cosP - z1 * sinP) * perspective, depth };
  }

  const grid = new Path2D();
  for (const line of gridLines) {
    let connected = false;
    for (const xyz of line) {
      const point = rotate(...xyz);
      if (point.depth > -0.15) {
        if (connected) grid.lineTo(point.x, -point.y);
        else grid.moveTo(point.x, -point.y);
      }
      connected = point.depth > -0.15;
    }
  }
  const cloud = points.map((sample, index) => ({ sample, index, ...rotate(sample.sx, sample.sy, sample.sz) }));
  cloud.sort((a, b) => a.depth - b.depth);
  return { cloud, grid, rotate };
}

function drawGrid(ctx, w, h, radius, grid, sphere) {
  const cx = w / 2, cy = h / 2;
  ctx.fillStyle = "#0b1829";
  ctx.fillRect(0, 0, w, h);
  if (sphere > 0) {
    ctx.save();
    ctx.globalAlpha = sphere;
    ctx.translate(cx, cy);
    ctx.scale(radius, radius);
    const glow = ctx.createRadialGradient(-0.34, -0.4, 0.04, 0, 0, 1);
    glow.addColorStop(0, "#204366");
    glow.addColorStop(0.72, "#142e48");
    glow.addColorStop(1, "#0e2136");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, TAU);
    ctx.fill();
    ctx.lineWidth = 1 / radius;
    ctx.strokeStyle = "#48657d";
    ctx.stroke();
    ctx.strokeStyle = "rgba(154, 198, 230, 0.21)";
    ctx.stroke(grid);
    ctx.restore();
  }
  if (sphere < 1) {
    ctx.save();
    ctx.globalAlpha = 1 - sphere;
    for (let i = 0; i <= 4; i++) {
      const x = 34 + i * (w - 68) / 4, y = 34 + i * (h - 68) / 4;
      ctx.strokeStyle = i === 2 ? "#466079" : "#243a50";
      ctx.beginPath();
      ctx.moveTo(x, 34);
      ctx.lineTo(x, h - 34);
      ctx.moveTo(34, y);
      ctx.lineTo(w - 34, y);
      ctx.stroke();
    }
    ctx.restore();
  }
}

export class Viewport {
  constructor(canvas, round, stat) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.focus = canvas.parentElement.querySelector(".point-focus");
    this.round = round;
    this.stat = stat;
    this.layers = Array.from({ length: 2 }, () => {
      const buffer = document.createElement("canvas");
      return { buffer, ctx: buffer.getContext("2d", { alpha: false }), frame: null };
    });
  }

  layout(scene, sphere) {
    const { width: w, height: h } = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio, 2);
    const radius = Math.min(w, h) * 0.405;
    this.w = w;
    this.h = h;
    this.radius = radius;
    this.sphere = sphere;
    this.grid = scene.grid;
    for (const surface of [this.ctx, ...this.layers.map((layer) => layer.ctx)]) {
      const bw = Math.max(1, Math.round(w * dpr)), bh = Math.max(1, Math.round(h * dpr));
      if (surface.canvas.width !== bw || surface.canvas.height !== bh) {
        surface.canvas.width = bw;
        surface.canvas.height = bh;
      }
      surface.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    const screenX = (flat, globe) => w / 2 + mix(flat * (w / 2 - 34), globe * radius, sphere);
    const screenY = (flat, globe) => h / 2 - mix(flat * (h / 2 - 34), globe * radius, sphere);
    const baseRadius = scene.cloud.length > 600 ? 2.6 : 4.1;
    this.dots = scene.cloud.map(({ sample, index, x, y, depth }) => {
      const nearness = (depth + 1) / 2;
      return {
        index, x: screenX(sample.x, x), y: screenY(sample.y, y),
        r: baseRadius * mix(1, 0.72 + 0.35 * nearness, sphere),
        alpha: mix(0.82, 0.24 + 0.72 * nearness, sphere),
      };
    });
    this.centers = this.model.history.map((frame) => frame.centers2d.map(([x, y], i) => {
      const globe = scene.rotate(...frame.centers3d[i]);
      return { x: screenX(x, globe.x), y: screenY(y, globe.y) };
    }));
    for (const layer of this.layers) layer.frame = null;
  }

  // Adjacent iterations use opposite buffers. Only camera or assignment changes repaint the cloud.
  cloudLayer(index) {
    const layer = this.layers[index % 2];
    const frame = this.model.history[index];
    if (layer.frame === frame) return layer.buffer;
    const ctx = layer.ctx;
    drawGrid(ctx, this.w, this.h, this.radius, this.grid, this.sphere);
    for (const dot of this.dots) {
      ctx.globalAlpha = dot.alpha;
      ctx.fillStyle = CLUSTER_COLORS[frame.assignments[dot.index]];
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, dot.r, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    layer.frame = frame;
    return layer.buffer;
  }

  draw(position, trails) {
    const { ctx, model } = this;
    const last = model.history.length - 1;
    const step = Math.min(position, last);
    const index = Math.floor(step), next = Math.min(index + 1, last);
    const fraction = step - index;
    const t = fraction * fraction * (3 - 2 * fraction);
    const frame = model.history[index];
    ctx.drawImage(this.cloudLayer(index), 0, 0, this.w, this.h);
    if (fraction > 0) {
      ctx.globalAlpha = t;
      ctx.drawImage(this.cloudLayer(next), 0, 0, this.w, this.h);
      ctx.globalAlpha = 1;
    }

    for (const [c, a] of this.centers[index].entries()) {
      const b = this.centers[next][c];
      const x = mix(a.x, b.x, t), y = mix(a.y, b.y, t);
      const color = CLUSTER_COLORS[c];
      if (trails && step > 0) {
        const seed = this.centers[0][c];
        ctx.beginPath();
        ctx.moveTo(seed.x, seed.y);
        for (let i = 1; i <= index; i++) ctx.lineTo(this.centers[i][c].x, this.centers[i][c].y);
        ctx.lineTo(x, y);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.7;
        ctx.stroke();
        ctx.save();
        ctx.translate(seed.x, seed.y);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = "#0b1829";
        ctx.fillRect(-3, -3, 6, 6);
        ctx.strokeStyle = "#e1f1ff";
        ctx.lineWidth = 1.2;
        ctx.strokeRect(-3, -3, 6, 6);
        ctx.restore();
      }

      const empty = frame.clusterSizes[c] === 0;
      const size = empty ? 7 : 9;
      if (fraction > 0 && Math.hypot(a.x - b.x, a.y - b.y) > 2) {
        ctx.globalAlpha = 0.38 * Math.sin(Math.PI * fraction);
        ctx.beginPath();
        ctx.arc(x, y, size + 2 + 6 * t, 0, TAU);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = color;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      ctx.beginPath();
      ctx.arc(x, y, size, 0, TAU);
      ctx.fillStyle = empty ? "#572d37" : "#102237";
      ctx.fill();
      ctx.lineWidth = 2.3;
      ctx.strokeStyle = empty ? "#fca5a5" : color;
      ctx.stroke();
      ctx.font = "600 10px 'IBM Plex Mono', monospace";
      ctx.fillStyle = "#fff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(c + 1), x, y + 0.5);
    }
    if (this.frame !== frame) {
      this.frame = frame;
      this.round.textContent = `第 ${frame.iteration} 轮`;
      this.stat.textContent = `余弦 ${frame.meanCosine.toFixed(4)}　·　点积 ${integer.format(frame.dotProducts)}`;
    }
  }

  hit(x, y) {
    let closest = null, distance = 11 * 11;
    for (let i = this.dots.length - 1; i >= 0; i--) {
      const dot = this.dots[i];
      const d = (dot.x - x) ** 2 + (dot.y - y) ** 2;
      if (d < distance) {
        closest = dot;
        distance = d;
      }
    }
    return closest;
  }
}
