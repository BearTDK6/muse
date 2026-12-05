import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canMergeTables,
  mergeTables,
  mergeWouldDissolveTable,
  TableError,
  type TableSnapshot,
} from '../src/tables.ts';

function table(id: string, playerIds: string[], handPhase: TableSnapshot['handPhase'] = null): TableSnapshot {
  return { id, playerIds, handPhase };
}

function sortedIds(tables: TableSnapshot[]): string[][] {
  return tables.map((t) => [...t.playerIds].sort());
}

// ---------------------------------------------------------------------------
// canMergeTables — merge only between hands
// ---------------------------------------------------------------------------

test('canMergeTables is true between hands, false while any table is mid-hand', () => {
  assert.equal(canMergeTables([]), true);
  assert.equal(
    canMergeTables([table('t1', ['a', 'b']), table('t2', ['c', 'd'])]),
    true,
  );
  assert.equal(
    canMergeTables([
      table('t1', ['a', 'b'], 'waiting'),
      table('t2', ['c', 'd'], 'hand-completed'),
      table('t3', ['e', 'f'], 'next-hand'),
    ]),
    true,
  );
  for (const phase of ['pre-flop', 'flop', 'turn', 'river', 'showdown'] as const) {
    assert.equal(
      canMergeTables([table('t1', ['a', 'b']), table('t2', ['c', 'd'], phase)]),
      false,
      `phase ${phase} must block a merge`,
    );
  }
  // One mid-hand table blocks the merge even when the others are idle.
  assert.equal(
    canMergeTables([
      table('t1', ['a', 'b'], 'hand-completed'),
      table('t2', ['c', 'd'], 'flop'),
    ]),
    false,
  );
});

// ---------------------------------------------------------------------------
// mergeTables — never mid-hand
// ---------------------------------------------------------------------------

test('mergeTables throws merge_mid_hand while any table is mid-hand', () => {
  const tables = [
    table('t1', ['a', 'b', 'c'], 'hand-completed'),
    table('t2', ['d'], 'flop'),
  ];
  assert.throws(() => mergeTables(tables), (e: unknown) => {
    assert.ok(e instanceof TableError);
    assert.equal(e.code, 'merge_mid_hand');
    return true;
  });
  // The input is untouched by the failed merge.
  assert.deepEqual(tables[0].playerIds, ['a', 'b', 'c']);
  assert.deepEqual(tables[1].playerIds, ['d']);
});

test('mergeTables is a no-op when no table can be dissolved yet', () => {
  const tables = [
    table('t1', ['a', 'b', 'c', 'd', 'e'], 'hand-completed'),
    table('t2', ['f', 'g', 'h', 'i', 'j'], 'waiting'),
  ];
  const merged = mergeTables(tables);
  assert.deepEqual(
    merged.map((t) => t.id),
    ['t1', 't2'],
  );
  assert.deepEqual(sortedIds(merged), [['a', 'b', 'c', 'd', 'e'], ['f', 'g', 'h', 'i', 'j']]);
  // No re-seating happened: same ids, same seats, same phases.
  assert.equal(merged[0].handPhase, 'hand-completed');
  assert.equal(merged[1].handPhase, 'waiting');
});

test('mergeTables dissolves a short table between hands and rebalances', () => {
  const tables = [
    table('t1', ['a', 'b', 'c'], 'hand-completed'),
    table('t2', ['d', 'e'], 'waiting'),
    table('t3', ['f', 'g'], 'hand-completed'),
  ];
  const merged = mergeTables(tables);
  // 7 players fit on 2 tables: one table dissolves.
  assert.equal(merged.length, 2);
  assert.deepEqual(
    merged.map((t) => t.id),
    ['t1', 't2'],
  );
  const all = merged.flatMap((t) => t.playerIds);
  assert.equal(all.length, 7);
  assert.deepEqual([...all].sort(), ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  // Balanced: sizes differ by at most 1 (4 + 3).
  assert.deepEqual(
    merged.map((t) => t.playerIds.length).sort(),
    [3, 4],
  );
  // Merged tables start between hands.
  assert.ok(merged.every((t) => t.handPhase === null));
});

test('mergeTables merges down to a single final table', () => {
  const tables = [
    table('t1', ['a', 'b', 'c'], 'hand-completed'),
    table('t2', ['d', 'e', 'f'], 'waiting'),
  ];
  const merged = mergeTables(tables);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 't1');
  assert.deepEqual([...merged[0].playerIds].sort(), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.equal(merged[0].handPhase, null);
});

test('mergeTables respects a custom maxPerTable', () => {
  const tables = [
    table('t1', ['a', 'b'], 'hand-completed'),
    table('t2', ['c', 'd'], 'waiting'),
  ];
  // 4 players on tables of at most 2: already minimal, no merge.
  assert.equal(mergeTables(tables, 2).length, 2);
  // Same players with max 4 per table: merge to one table.
  const merged = mergeTables(tables, 4);
  assert.equal(merged.length, 1);
  assert.deepEqual([...merged[0].playerIds].sort(), ['a', 'b', 'c', 'd']);
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

test('mergeTables rejects a player seated at two tables and empty tables', () => {
  assert.throws(
    () =>
      mergeTables([
        table('t1', ['a', 'b']),
        table('t2', ['b', 'c']),
      ]),
    (e: unknown) => {
      assert.ok(e instanceof TableError);
      assert.equal(e.code, 'duplicate_player');
      return true;
    },
  );
  assert.throws(
    () => mergeTables([table('t1', ['a']), table('t2', [])]),
    (e: unknown) => {
      assert.ok(e instanceof TableError);
      assert.equal(e.code, 'empty_table');
      return true;
    },
  );
});

test('mergeWouldDissolveTable reports whether a merge would change anything', () => {
  assert.equal(
    mergeWouldDissolveTable([
      table('t1', ['a', 'b', 'c']),
      table('t2', ['d', 'e']),
      table('t3', ['f', 'g']),
    ]),
    true,
  );
  assert.equal(
    mergeWouldDissolveTable([
      table('t1', ['a', 'b', 'c', 'd', 'e']),
      table('t2', ['f', 'g', 'h', 'i', 'j']),
    ]),
    false,
  );
});
