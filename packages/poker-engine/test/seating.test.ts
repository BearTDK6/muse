import test from 'node:test';
import assert from 'node:assert/strict';
import { balanceTables, tableCountForPlayers } from '../src/seating.ts';

const players = (n: number) => Array.from({ length: n }, (_, i) => `player-${i + 1}`);

test('20 players split into 4 tables of 5', () => {
  const tables = balanceTables(players(20));
  assert.equal(tables.length, 4);
  assert.deepEqual(tables.map((t) => t.length), [5, 5, 5, 5]);
});

test('table sizes differ by at most 1 and never exceed 6', () => {
  for (let n = 1; n <= 20; n++) {
    const tables = balanceTables(players(n));
    const sizes = tables.map((t) => t.length);
    assert.ok(Math.max(...sizes) <= 6, `${n} players: table too large`);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, `${n} players: unbalanced`);
    assert.equal(sizes.reduce((a, b) => a + b, 0), n, `${n} players: lost a player`);
    const assigned = new Set(tables.flat());
    assert.equal(assigned.size, n, `${n} players: duplicate or missing player`);
  }
});

test('7 players split into 4 + 3', () => {
  const tables = balanceTables(players(7));
  assert.deepEqual(tables.map((t) => t.length), [4, 3]);
});

test('empty input returns no tables', () => {
  assert.deepEqual(balanceTables([]), []);
});

test('tableCountForPlayers matches the PRD table', () => {
  assert.equal(tableCountForPlayers(20), 4);
  assert.equal(tableCountForPlayers(16), 3);
  assert.equal(tableCountForPlayers(12), 2);
  assert.equal(tableCountForPlayers(8), 2);
  assert.equal(tableCountForPlayers(6), 1);
  assert.equal(tableCountForPlayers(0), 0);
});
