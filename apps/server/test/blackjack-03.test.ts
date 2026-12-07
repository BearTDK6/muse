import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import {
  DEALER_MIN_CHIPS_MULTIPLIER,
  InMemoryBlackjackTableStore,
  nextDealerSeatNumber,
  nextFreeSeatNumber,
  validateBlackjackTableCreate,
} from '../src/blackjack.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryUserStore } from '../src/users.ts';

// XB-03 acceptance (HTTP half — the live half runs against a real
// Postgres + the real server; see docs/task-breakdown.md XB-03):
// create/list/read a free-play table; buy-in moves wallet -> seat and
// leave refunds it in full; top-up moves wallet -> seat; bets open a
// hand with the dealer picked by clockwise rotation and are deducted
// from the seat; a replayed identical bet deducts nothing; the dealer
// cannot bet; nobody can be dealer twice in one hand.

const SECRET = 'xb-03-test-secret';

async function startTestServer() {
  const users = new InMemoryUserStore();
  const audit = new InMemoryAuditLogStore();
  const server = createAppServer({
    auth: {
      jwtSecret: SECRET,
      jwtExpiresInSeconds: 3600,
      allowedEmails: parseAllowedEmails(
        'admin@company.com,alice@company.com,bob@company.com,carol@company.com,dave@company.com',
      ),
    },
    users,
    audit,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  return { server, users, audit, base };
}

async function loginOk(base: string, email: string) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, email);
  return (await res.json()) as { token: string; user: Record<string, unknown> };
}

async function call(
  base: string,
  token: string | null,
  method: string,
  path: string,
  body?: Record<string, unknown>,
) {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'content-type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

type TableBody = Record<string, unknown> & {
  id: string;
  seats: Array<Record<string, unknown>>;
};

async function createTableOk(
  base: string,
  token: string,
  body: Record<string, unknown> = { name: 'Friday Xi Rach', minBet: 100, maxBet: 1000 },
) {
  const res = await call(base, token, 'POST', '/api/blackjack/tables', body);
  assert.equal(res.status, 201, JSON.stringify(body));
  return (await res.json()) as TableBody;
}

async function joinOk(base: string, token: string, tableId: string, buyIn: number) {
  const res = await call(base, token, 'POST', `/api/blackjack/tables/${tableId}/join`, { buyIn });
  assert.equal(res.status, 201, `join ${buyIn}`);
  return (await res.json()) as {
    table: TableBody;
    seat: Record<string, unknown>;
    walletBalance: number;
  };
}

// --- Dealer rotation (pure function) ----------------------------------------

test('XB-03: dealer rotation starts at the lowest eligible seat', () => {
  const seats = [
    { userId: 'a', seatNumber: 1, chipBalance: 5000, isActive: true },
    { userId: 'b', seatNumber: 2, chipBalance: 5000, isActive: true },
  ];
  assert.equal(nextDealerSeatNumber(seats, null, 1000), 1);
});

test('XB-03: dealer rotation moves clockwise and wraps around', () => {
  const seats = [
    { userId: 'a', seatNumber: 1, chipBalance: 5000, isActive: true },
    { userId: 'b', seatNumber: 2, chipBalance: 5000, isActive: true },
    { userId: 'c', seatNumber: 3, chipBalance: 5000, isActive: true },
  ];
  assert.equal(nextDealerSeatNumber(seats, 1, 1000), 2);
  assert.equal(nextDealerSeatNumber(seats, 2, 1000), 3);
  assert.equal(nextDealerSeatNumber(seats, 3, 1000), 1);
});

test('XB-03: dealer rotation skips seats short of 5x maxBet and inactive seats', () => {
  const seats = [
    { userId: 'a', seatNumber: 1, chipBalance: 4999, isActive: true },
    { userId: 'b', seatNumber: 2, chipBalance: 5000, isActive: false },
    { userId: 'c', seatNumber: 3, chipBalance: 5000, isActive: true },
  ];
  // Only seat 3 can deal, from any current dealer.
  assert.equal(nextDealerSeatNumber(seats, null, 1000), 3);
  assert.equal(nextDealerSeatNumber(seats, 1, 1000), 3);
  assert.equal(nextDealerSeatNumber(seats, 3, 1000), 3);
  assert.equal(DEALER_MIN_CHIPS_MULTIPLIER, 5);
});

test('XB-03: dealer rotation returns null when nobody can deal', () => {
  const seats = [
    { userId: 'a', seatNumber: 1, chipBalance: 4999, isActive: true },
    { userId: 'b', seatNumber: 2, chipBalance: 100, isActive: true },
  ];
  assert.equal(nextDealerSeatNumber(seats, null, 1000), null);
});

test('XB-03: dealer rotation excludes players who already bet in the hand', () => {
  const seats = [
    { userId: 'a', seatNumber: 1, chipBalance: 5000, isActive: true },
    { userId: 'b', seatNumber: 2, chipBalance: 5000, isActive: true },
  ];
  // The opener (seat 1) cannot be the dealer of the hand they open.
  assert.equal(nextDealerSeatNumber(seats, null, 1000, ['a']), 2);
  assert.equal(nextDealerSeatNumber(seats, 1, 1000, ['a', 'b']), null);
});

test('XB-03: next free seat number is the lowest free one', () => {
  assert.equal(nextFreeSeatNumber([], 6), 1);
  assert.equal(
    nextFreeSeatNumber(
      [
        { seatNumber: 1, isActive: true },
        { seatNumber: 3, isActive: true },
      ],
      6,
    ),
    2,
  );
  assert.equal(
    nextFreeSeatNumber(
      [
        { seatNumber: 1, isActive: true },
        { seatNumber: 2, isActive: true },
      ],
      2,
    ),
    null,
  );
});

test('XB-03: create-table validation rejects bad bets and player counts', () => {
  assert.equal(validateBlackjackTableCreate({ name: '  ', minBet: 100, maxBet: 1000 }).ok, false);
  assert.equal(
    validateBlackjackTableCreate({ name: 'T', minBet: 0, maxBet: 1000 }).ok,
    false,
  );
  assert.equal(
    validateBlackjackTableCreate({ name: 'T', minBet: 100, maxBet: 50 }).ok,
    false,
  );
  assert.equal(
    validateBlackjackTableCreate({ name: 'T', minBet: 100, maxBet: 1000, maxPlayers: 1 }).ok,
    false,
  );
  assert.equal(
    validateBlackjackTableCreate({ name: 'T', minBet: 100, maxBet: 1000, maxPlayers: 7 }).ok,
    false,
  );
  const good = validateBlackjackTableCreate({ name: ' T ', minBet: 100, maxBet: 1000 });
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.input.name, 'T');
    assert.equal(good.input.maxPlayers, 6);
  }
});

// --- Wallet (store level) ---------------------------------------------------

test('XB-03: wallet starts at 10,000 and never goes negative', async () => {
  const users = new InMemoryUserStore();
  const user = await users.create({ email: 'alice@company.com', fullName: 'Alice' });
  assert.equal(user.chipBalance, 10000);
  assert.equal(await users.adjustWallet(user.id, -10001), null);
  assert.equal(await users.walletBalance(user.id), 10000);
  assert.equal(await users.adjustWallet(user.id, -4000), 6000);
  assert.equal(await users.adjustWallet(user.id, 4000), 10000);
  assert.equal(await users.adjustWallet('no-such-user', -1), null);
});

// --- Tables (HTTP) ----------------------------------------------------------

test('XB-03: create/list/read a table; validation and auth enforced', async () => {
  const { server, base } = await startTestServer();
  try {
    const alice = await loginOk(base, 'alice@company.com');
    const anon = await call(base, null, 'GET', '/api/blackjack/tables');
    assert.equal(anon.status, 401);

    const created = await createTableOk(base, alice.token, {
      name: 'Friday Xi Rach',
      minBet: 100,
      maxBet: 1000,
      maxPlayers: 4,
    });
    assert.equal(created.status, 'OPEN');
    assert.equal(created.minBet, 100);
    assert.equal(created.maxBet, 1000);
    assert.equal(created.maxPlayers, 4);
    assert.equal(created.currentDealerSeatNumber, null);
    assert.equal(created.currentHandId, null);
    assert.deepEqual(created.seats, []);

    const badMin = await call(base, alice.token, 'POST', '/api/blackjack/tables', {
      name: 'Bad',
      minBet: 100,
      maxBet: 50,
    });
    assert.equal(badMin.status, 400);
    const badPlayers = await call(base, alice.token, 'POST', '/api/blackjack/tables', {
      name: 'Bad',
      minBet: 100,
      maxBet: 1000,
      maxPlayers: 7,
    });
    assert.equal(badPlayers.status, 400);

    const list = await call(base, alice.token, 'GET', '/api/blackjack/tables');
    assert.equal(list.status, 200);
    const listed = (await list.json()) as { tables: TableBody[]; total: number };
    assert.equal(listed.total, 1);
    assert.equal(listed.tables[0]!.id, created.id);

    const read = await call(base, alice.token, 'GET', `/api/blackjack/tables/${created.id}`);
    assert.equal(read.status, 200);
    const missing = await call(base, alice.token, 'GET', '/api/blackjack/tables/no-such-id');
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as Record<string, unknown>)['error'], 'not_found');
  } finally {
    server.close();
  }
});

test('XB-03: join moves wallet -> seat, leave refunds it in full', async () => {
  const { server, base } = await startTestServer();
  try {
    const alice = await loginOk(base, 'alice@company.com');
    const table = await createTableOk(base, alice.token);
    const joined = await joinOk(base, alice.token, table.id, 1000);
    assert.equal(joined.seat['seatNumber'], 1);
    assert.equal(joined.seat['chipBalance'], 1000);
    assert.equal(joined.walletBalance, 9000);
    assert.equal(joined.table.seats.length, 1);

    // A second join is refused without moving chips again.
    const again = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/join`, {
      buyIn: 1000,
    });
    assert.equal(again.status, 409);
    assert.equal(((await again.json()) as Record<string, unknown>)['error'], 'already_seated');
    const me = (await (
      await call(base, alice.token, 'GET', '/api/users/me')
    ).json()) as Record<string, unknown>;
    assert.equal(me['chipBalance'], 9000);

    // Leave refunds the whole seat to the wallet and frees the seat.
    const left = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/leave`);
    assert.equal(left.status, 200);
    const leftBody = (await left.json()) as {
      refundedChips: number;
      walletBalance: number;
      table: TableBody;
    };
    assert.equal(leftBody.refundedChips, 1000);
    assert.equal(leftBody.walletBalance, 10000);
    assert.deepEqual(leftBody.table.seats, []);

    const leftAgain = await call(
      base,
      alice.token,
      'POST',
      `/api/blackjack/tables/${table.id}/leave`,
    );
    assert.equal(leftAgain.status, 404);
    assert.equal(((await leftAgain.json()) as Record<string, unknown>)['error'], 'not_seated');
  } finally {
    server.close();
  }
});

test('XB-03: join rejects a buy-in below minBet, above the wallet, or into a full table', async () => {
  const { server, base } = await startTestServer();
  try {
    const alice = await loginOk(base, 'alice@company.com');
    const bob = await loginOk(base, 'bob@company.com');
    const carol = await loginOk(base, 'carol@company.com');
    const table = await createTableOk(base, alice.token, {
      name: 'Tiny',
      minBet: 100,
      maxBet: 1000,
      maxPlayers: 2,
    });

    const tooSmall = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/join`, {
      buyIn: 50,
    });
    assert.equal(tooSmall.status, 409);
    assert.equal(((await tooSmall.json()) as Record<string, unknown>)['error'], 'buy_in_too_small');

    const tooBig = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/join`, {
      buyIn: 10001,
    });
    assert.equal(tooBig.status, 409);
    assert.equal(((await tooBig.json()) as Record<string, unknown>)['error'], 'insufficient_wallet');

    const badType = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/join`, {
      buyIn: 100.5,
    });
    assert.equal(badType.status, 400);

    await joinOk(base, alice.token, table.id, 1000);
    await joinOk(base, bob.token, table.id, 1000);
    const full = await call(base, carol.token, 'POST', `/api/blackjack/tables/${table.id}/join`, {
      buyIn: 1000,
    });
    assert.equal(full.status, 409);
    assert.equal(((await full.json()) as Record<string, unknown>)['error'], 'table_full');

    const missing = await call(base, carol.token, 'POST', '/api/blackjack/tables/no-such/join', {
      buyIn: 1000,
    });
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});

test('XB-03: top-up moves wallet -> seat; a broke seat cannot bet until topped up', async () => {
  const { server, base } = await startTestServer();
  try {
    const alice = await loginOk(base, 'alice@company.com');
    const bob = await loginOk(base, 'bob@company.com');
    const table = await createTableOk(base, alice.token);
    await joinOk(base, alice.token, table.id, 100);
    await joinOk(base, bob.token, table.id, 5000);

    // Alice's seat holds 100 (the minBet); a 500 bet is out of reach.
    const short = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
      amount: 500,
    });
    assert.equal(short.status, 409);
    assert.equal(
      ((await short.json()) as Record<string, unknown>)['error'],
      'insufficient_seat_chips',
    );

    const topped = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/topup`, {
      amount: 900,
    });
    assert.equal(topped.status, 200);
    const toppedBody = (await topped.json()) as {
      seat: Record<string, unknown>;
      walletBalance: number;
    };
    assert.equal(toppedBody.seat['chipBalance'], 1000);
    assert.equal(toppedBody.walletBalance, 9000);

    const tooMuch = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/topup`, {
      amount: 9001,
    });
    assert.equal(tooMuch.status, 409);
    assert.equal(
      ((await tooMuch.json()) as Record<string, unknown>)['error'],
      'insufficient_wallet',
    );

    const noSeat = await call(base, (await loginOk(base, 'carol@company.com')).token, 'POST', `/api/blackjack/tables/${table.id}/topup`, {
      amount: 100,
    });
    assert.equal(noSeat.status, 409);
    assert.equal(((await noSeat.json()) as Record<string, unknown>)['error'], 'not_seated');
  } finally {
    server.close();
  }
});

test('XB-03: first bet opens the hand and picks the dealer by rotation; chips are conserved', async () => {
  const { server, base, users } = await startTestServer();
  try {
    const alice = await loginOk(base, 'alice@company.com');
    const bob = await loginOk(base, 'bob@company.com');
    const carol = await loginOk(base, 'carol@company.com');
    const dave = await loginOk(base, 'dave@company.com');
    const table = await createTableOk(base, alice.token);
    await joinOk(base, alice.token, table.id, 5000);
    await joinOk(base, bob.token, table.id, 5000);
    await joinOk(base, carol.token, table.id, 5000);
    await joinOk(base, dave.token, table.id, 100);

    // Alice opens betting: she cannot be the dealer of the hand she
    // opens, so the lowest eligible seat after her — Bob, seat 2 — deals.
    const betRes = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
      amount: 100,
    });
    assert.equal(betRes.status, 201);
    const betBody = (await betRes.json()) as {
      table: TableBody;
      hand: Record<string, unknown>;
      bet: Record<string, unknown>;
      replayed: boolean;
    };
    assert.equal(betBody.hand['handNumber'], 1);
    assert.equal(betBody.hand['status'], 'BETTING');
    assert.equal(betBody.hand['dealerUserId'], bob.user['id']);
    assert.equal(betBody.table['status'], 'PLAYING');
    assert.equal(betBody.table['currentDealerSeatNumber'], 2);
    assert.equal(betBody.table['currentHandId'], betBody.hand['id']);
    assert.equal(betBody.bet['bet'], 100);
    assert.equal(betBody.bet['seatChipBalance'], 4900);
    assert.equal(betBody.replayed, false);

    // The dealer cannot bet in their own hand.
    const dealerBet = await call(base, bob.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
      amount: 100,
    });
    assert.equal(dealerBet.status, 409);
    assert.equal(
      ((await dealerBet.json()) as Record<string, unknown>)['error'],
      'dealer_cannot_bet',
    );

    // A second, different bet in the same hand is refused; replaying
    // the identical bet returns the stored bet and deducts nothing.
    const second = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
      amount: 200,
    });
    assert.equal(second.status, 409);
    assert.equal(((await second.json()) as Record<string, unknown>)['error'], 'already_bet');
    const replay = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
      amount: 100,
    });
    assert.equal(replay.status, 200);
    const replayBody = (await replay.json()) as { bet: Record<string, unknown>; replayed: boolean };
    assert.equal(replayBody.replayed, true);
    assert.equal(replayBody.bet['seatChipBalance'], 4900);

    // Bets outside [minBet, maxBet] are refused.
    const low = await call(base, carol.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
      amount: 50,
    });
    assert.equal(low.status, 409);
    assert.equal(((await low.json()) as Record<string, unknown>)['error'], 'bet_out_of_range');
    const high = await call(base, carol.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
      amount: 1001,
    });
    assert.equal(high.status, 409);
    assert.equal(((await high.json()) as Record<string, unknown>)['error'], 'bet_out_of_range');

    // Carol joins the open hand; Dave cannot bet more than his seat holds.
    const carolBet = await call(base, carol.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
      amount: 100,
    });
    assert.equal(carolBet.status, 201);
    const daveBet = await call(base, dave.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
      amount: 500,
    });
    assert.equal(daveBet.status, 409);
    assert.equal(
      ((await daveBet.json()) as Record<string, unknown>)['error'],
      'insufficient_seat_chips',
    );

    // Nobody with an open bet (or the dealer) can leave mid-hand; Dave
    // (no bet) can, and gets his 100 chips back.
    for (const [token, error] of [
      [alice.token, 'has_active_bet'],
      [bob.token, 'dealer_of_active_hand'],
      [carol.token, 'has_active_bet'],
    ] as const) {
      const leave = await call(base, token, 'POST', `/api/blackjack/tables/${table.id}/leave`);
      assert.equal(leave.status, 409);
      assert.equal(((await leave.json()) as Record<string, unknown>)['error'], error);
    }
    const daveLeave = await call(base, dave.token, 'POST', `/api/blackjack/tables/${table.id}/leave`);
    assert.equal(daveLeave.status, 200);
    const daveLeft = (await daveLeave.json()) as { refundedChips: number; walletBalance: number };
    assert.equal(daveLeft.refundedChips, 100);
    assert.equal(daveLeft.walletBalance, 10000);

    // Chip conservation: 4 x 10,000 starting wallets == wallets + seats
    // + bets held in the open hand.
    const wallets = [alice, bob, carol, dave].map((u) => u.user['id'] as string);
    let walletTotal = 0;
    for (const id of wallets) {
      walletTotal += (await users.findById(id))!.chipBalance;
    }
    const after = (await (
      await call(base, alice.token, 'GET', `/api/blackjack/tables/${table.id}`)
    ).json()) as TableBody;
    const seatTotal = after.seats.reduce(
      (sum, seat) => sum + (seat['chipBalance'] as number),
      0,
    );
    assert.equal(walletTotal + seatTotal + 200, 40000);
  } finally {
    server.close();
  }
});

test('XB-03: a hand cannot open when no seat can deal', async () => {
  const { server, base } = await startTestServer();
  try {
    const alice = await loginOk(base, 'alice@company.com');
    // Dealer needs 5 x 5000 = 25,000 chips; the richest wallet is 10,000.
    const table = await createTableOk(base, alice.token, {
      name: 'High Rollers',
      minBet: 100,
      maxBet: 5000,
    });
    await joinOk(base, alice.token, table.id, 10000);
    const bet = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
      amount: 100,
    });
    assert.equal(bet.status, 409);
    assert.equal(
      ((await bet.json()) as Record<string, unknown>)['error'],
      'no_eligible_dealer',
    );
  } finally {
    server.close();
  }
});

test('XB-03: blackjack actions are written to the audit log', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    const bob = await loginOk(base, 'bob@company.com');
    const table = await createTableOk(base, alice.token);
    await joinOk(base, alice.token, table.id, 5000);
    await joinOk(base, bob.token, table.id, 5000);
    const bet = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
      amount: 100,
    });
    assert.equal(bet.status, 201);
    // A replayed bet moves no chips and writes no second audit row.
    const replay = await call(base, alice.token, 'POST', `/api/blackjack/tables/${table.id}/bet`, {
      amount: 100,
    });
    assert.equal(replay.status, 200);

    const log = await call(base, admin.token, 'GET', '/api/admin/audit-log?limit=100');
    assert.equal(log.status, 200);
    const entries = ((await log.json()) as { entries: Array<Record<string, unknown>> }).entries;
    const actions = entries.map((e) => e['action']);
    assert.ok(actions.includes('blackjack.table.create'));
    assert.equal(actions.filter((a) => a === 'blackjack.table.join').length, 2);
    assert.equal(actions.filter((a) => a === 'blackjack.table.bet').length, 1);
    const betEntry = entries.find((e) => e['action'] === 'blackjack.table.bet')!;
    assert.equal(betEntry['entity'], 'BlackjackTable');
    assert.equal(betEntry['entityId'], table.id);
  } finally {
    server.close();
  }
});

// --- Store-level rotation across seats (first hand) -------------------------

test('XB-03: store opens the first hand with the lowest eligible dealer', async () => {
  const users = new InMemoryUserStore();
  const store = new InMemoryBlackjackTableStore(users);
  const alice = await users.create({ email: 'alice@company.com', fullName: 'Alice' });
  const bob = await users.create({ email: 'bob@company.com', fullName: 'Bob' });
  const table = await store.createTable({
    name: 'Store',
    minBet: 100,
    maxBet: 1000,
    maxPlayers: 6,
    createdById: alice.id,
  });
  await store.join(table.id, alice.id, 5000);
  await store.join(table.id, bob.id, 5000);
  // Bob opens: Alice (seat 1, lowest eligible) deals.
  const bet = await store.bet(table.id, bob.id, 100);
  assert.equal(bet.ok, true);
  if (bet.ok) {
    assert.equal(bet.hand.dealerUserId, alice.id);
    assert.equal(bet.table.currentDealerSeatNumber, 1);
    assert.equal(bet.hand.handNumber, 1);
  }
});
