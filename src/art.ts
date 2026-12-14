// Carteles decorativos. La clave solo varía el dibujo, sin interpretar destinos
// ni consultar coordenadas, reservas, perfiles o servicios de imágenes.

const painted = new WeakMap<HTMLCanvasElement, number>();
// Cielo, horizonte, crestas de lejos a cerca, agua, primer plano.
const palettes = [
  ["#3189b0", "#ffe9bb", "#7caeb5", "#38879a", "#185370", "#1596a9", "#0c354b"],
  ["#96699f", "#ffcf8a", "#d08778", "#985c78", "#574767", "#d57764", "#263457"],
  ["#398aa3", "#ffe5a5", "#86ac92", "#468a78", "#186365", "#2b9f92", "#143d49"],
  ["#4063a1", "#febaa8", "#958bab", "#666c9f", "#414b80", "#597fb1", "#202f55"],
  ["#dd7554", "#ffe59a", "#db9661", "#af5d49", "#703e50", "#cc724b", "#372942"],
  ["#316b96", "#d9f3e9", "#81abc4", "#487fa8", "#27547a", "#3987a3", "#152f50"],
];

function seedFor(key: string) {
  let seed = 2166136261;
  for (const ch of String(key)) seed = Math.imul(seed ^ ch.codePointAt(0)!, 16777619);
  return seed >>> 0;
}

function landscape(ctx: CanvasRenderingContext2D, width: number, height: number, seed: number) {
  const [sky, light, far, middle, near, water, ink] = palettes[seed % palettes.length];
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const unit = Math.min(width / 3, height);
  const horizon = height * (0.55 + random() * 0.1);
  const sun = width * (0.56 + random() * 0.12);
  const range = 2.8 + random() * 2.4;
  const frequency = 13 + random() * 24;
  const roughness = random() * 0.16;

  function fade(from: number, to: number, start: string, end: string) {
    const gradient = ctx.createLinearGradient(0, from, 0, to);
    gradient.addColorStop(0, start);
    gradient.addColorStop(1, end);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, from, width, to - from);
  }
  function disk(x: number, y: number, radius: number, color: string) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
  }

  fade(0, height, sky, light);
  const y = horizon * 0.58;
  disk(sun, y, unit * 0.24, "#fff7cf2b");
  disk(sun, y, unit * 0.175, "#fff3bf");
  ctx.fillStyle = "#fff4d94a";
  for (let i = 0; i < 32; i++) {
    ctx.fillRect(random() * width, random() * horizon, random() * width * 0.13, unit * 0.009);
  }

  // El valle enmarca el sol incluso en los recortes de tarjetas pequeñas.
  function ridge(base: number, amplitude: number, color: string) {
    const phase = random() * 2 * Math.PI;
    const waves = frequency * (0.7 + random() * 0.6);
    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let i = 0; i <= 110; i++) {
      const x = i / 110;
      const distance = Math.min(1, Math.abs(x - sun / width) * range);
      const summit =
        0.68 + 0.19 * Math.sin(x * waves + phase) + 0.08 * Math.cos(x * 62 + phase) + random() * roughness;
      ctx.lineTo(x * width, base - amplitude * summit * (0.12 + distance));
    }
    ctx.lineTo(width, height);
    ctx.fillStyle = color;
    ctx.fill();
  }
  ridge(horizon - height * 0.025, height * 0.38, far);
  ridge(horizon + height * 0.04, height * 0.32, middle);
  fade(horizon, height, light, water);
  ctx.fillStyle = "#fffaceb3";
  for (let i = 0; i < 90; i++) {
    const depth = random();
    const x = sun + (random() - 0.5) * unit * (depth + 0.1);
    ctx.fillRect(x, horizon + depth * (height - horizon), unit * random() * 0.09, unit * 0.009);
  }
  ridge(height * 0.86, height * 0.48, near);
  ridge(height * 1.05, height * 0.49, ink);

  // Trazo de viaje y avión de papel, con el mismo pliegue en todas las escalas.
  const x = width * (0.81 + random() * 0.065);
  const top = height * (0.24 + random() * 0.12);
  ctx.strokeStyle = "#fffdf2dc";
  ctx.lineWidth = Math.max(1, unit * 0.012);
  ctx.lineCap = "round";
  ctx.setLineDash([unit * 0.025, unit * 0.042]);
  ctx.beginPath();
  ctx.moveTo(width * 0.1, height);
  ctx.bezierCurveTo(width * 0.45, -0.25 * height, width * 0.59, height * (1 + random() * 0.18), x, top);
  ctx.stroke();
  ctx.translate(x, top);
  ctx.rotate(-0.33 - random() * 0.3);
  ctx.scale(unit * 0.2, unit * 0.2);
  for (const [a, b, c, d, color] of [
    [-0.6, -0.46, -0.28, -0.04, "#fffef1"],
    [-0.28, -0.04, -0.29, 0.27, ink],
    [-0.17, 0.025, 0.08, 0.46, "#ffcc00"],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(0.6, 0);
    ctx.lineTo(a, b);
    ctx.lineTo(c, d);
    ctx.fillStyle = color;
    ctx.fill();
  }
}

export function paint(canvas: HTMLCanvasElement, key: string, ratio = globalThis.devicePixelRatio || 1) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!(width > 0 && height > 0)) return;
  // Acotar los píxeles incluso en pantallas de alta densidad y con zoom.
  const scale = Math.min(ratio, 2, 2400 / width, 640 / height, Math.sqrt(480000 / (width * height)));
  const w = Math.max(1, Math.floor(width * scale)),
    h = Math.max(1, Math.floor(height * scale));
  const seed = seedFor(key);
  if (painted.get(canvas) === seed && canvas.width === w && canvas.height === h) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  canvas.width = w;
  canvas.height = h;
  ctx.save();
  landscape(ctx, w, h, seed);
  ctx.restore();
  painted.set(canvas, seed);
}
