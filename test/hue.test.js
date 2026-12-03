const test = require('node:test');
const assert = require('node:assert');
const H = require('../lib/hue');

test('split gives each hub channel its own flat rgb list', () => {
  const c = (v) => ({ red: v, green: v + 1, blue: v + 2 });
  assert.deepStrictEqual(H.split([c(1), c(4), c(7)], [1, 2]), [[1, 2, 3], [4, 5, 6, 7, 8, 9]]);
  assert.deepStrictEqual(H.split([c(1)], [0, 1]), [[], [1, 2, 3]]);
});

test('isHub matches the NZXT lighting hubs only', () => {
  assert.ok(H.isHub('NZXT Smart Device V2'));
  assert.ok(H.isHub('NZXT RGB & Fan Controller'));
  assert.ok(!H.isHub('NZXT Kraken X'));
  assert.ok(!H.isHub('ENE DRAM'));
});
