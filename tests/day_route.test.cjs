const { test } = require("node:test");
const assert = require("node:assert/strict");
const { shortest, directMetres } = require("../src/day-route.tsx");

test("Resuelve sentidos únicos, tramos sin carretera y extremos fijos", () => {
  const oneWay = [[0, 1, 4, 99], [null, 0, 40, 3], [null, 2, 0, null], [null, null, null, 0]];
  assert.deepEqual(shortest(oneWay), { order: [0, 2, 1, 3], total: 9 });
  oneWay[2][1] = null;
  assert.equal(shortest(oneWay), null);
  assert.deepEqual(shortest([[0, 0], [0, 0]]), { order: [0, 1], total: 0 });
});

test("Coincide con la enumeración completa para ocho visitas y conserva el orden en empates", () => {
  const weights = Array.from({ length: 10 }, (_, i) => Array.from({ length: 10 }, (_, j) =>
    i === j ? 0 : ((i * 19 + j * 37 + (i + 3) ** 2 * j) % 43)));
  function enumerate(index, rest) {
    if (!rest.length) return weights[index][9];
    return Math.min(...rest.map(next => weights[index][next] + enumerate(next, rest.filter(v => v !== next))));
  }
  const visits = Array.from({ length: 8 }, (_, i) => i + 1);
  const best = shortest(weights);
  assert.equal(best.total, enumerate(0, visits));
  assert.deepEqual(best.order.slice(1, -1).sort(), visits);
  assert.equal(best.order[0], 0);
  assert.equal(best.order.at(-1), 9);
  assert.deepEqual(shortest(weights.map(row => row.map(() => 1))).order, [0, ...visits, 9]);
});

test("Mide la distancia más corta sobre la esfera al cruzar el antimeridiano", () => {
  const a = { lat: 0, lon: 179.9 }, b = { lat: 0, lon: -179.9 };
  assert.equal(directMetres(a, a), 0);
  assert.ok(Math.abs(directMetres(a, b) - 22239) < 2);
});
