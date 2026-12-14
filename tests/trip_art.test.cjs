const { test } = require("node:test");
const assert = require("node:assert/strict");
const { paint } = require("../src/art.ts");
function moduleAt(pixelRatio) {
 return {paint: (canvas, key) => paint(canvas, key, pixelRatio)};
}

function surface(width, height) {
  const size = { width, height };
  const ops = [];
  const context = { createLinearGradient: () => ({ addColorStop() {} }) };
  for (const name of [
    "save", "restore", "beginPath", "moveTo", "lineTo", "arc", "fill", "stroke", "fillRect",
    "setLineDash", "bezierCurveTo", "translate", "rotate", "scale",
  ]) {
    context[name] = (...args) => ops.push([name, ...args]);
  }
  return {
    size, ops,
    getBoundingClientRect() { return this.size; },
    getContext: () => context,
  };
}

test("La portada local varía con la clave y se mantiene estable entre lienzos", () => {
  const art = moduleAt(1);
  const key = "viaje-prueba-東京-🗺️";
  const first = surface(480, 120), other = surface(480, 120), same = surface(480, 120);
  art.paint(first, key);
  art.paint(other, "viaje-prueba-2");
  art.paint(same, key);
  assert.ok(first.ops.length > 0);
  assert.deepEqual(same.ops, first.ops);
  assert.notDeepEqual(other.ops, first.ops);
  assert.equal(JSON.stringify(first).includes(key), false);
});

test("Reutiliza la portada y redibuja ante cambio de viaje o tamaño con DPR limitado", () => {
  const art = moduleAt(4), canvas = surface(340, 84);
  art.paint(canvas, "a");
  assert.equal(canvas.width, 680);
  assert.equal(canvas.height, 168);
  canvas.ops.length = 0;
  art.paint(canvas, "a");
  assert.equal(canvas.ops.length, 0);
  art.paint(canvas, "b");
  assert.ok(canvas.ops.length);
  canvas.ops.length = 0;
  canvas.size = { width: 3840, height: 800 };
  art.paint(canvas, "b");
  assert.ok(canvas.ops.length);
  assert.ok(canvas.width * canvas.height <= 480000);
  assert.ok(Math.abs(canvas.width / canvas.height - 4.8) < 0.02);
});

test("No requiere un lienzo disponible o visible para navegar", () => {
  const art = moduleAt(1);
  const canvas = surface(0, 0);
  canvas.getContext = () => { throw Error("No debería intentar pintar fuera de la vista"); };
  art.paint(canvas, "a");
  canvas.size = { width: 320, height: 90 };
  canvas.getContext = () => null;
  art.paint(canvas, "a");
  assert.equal(canvas.ops.length, 0);
});
