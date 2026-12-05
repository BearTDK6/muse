# Poker Game Engine Specification

Source: PRD §Module 03 (`docs/prd.md`). This is deliverable 4 of the five
follow-up deliverables named in issue #1 — and the one the PRD says to
clarify first, because it decides the correctness and fairness of the game.

Status: **implemented in part** — `packages/poker-engine` already contains
the tested core below. Betting rounds, pot manager, side pots and the hand
state machine are specified here and tracked as small issues in
`docs/task-breakdown.md` (ENG-*), not built in the INIT commit.

## 1. Rules

- Texas Hold'em No-Limit, freezeout tournament.
- Starting chips: 10,000. Blinds start at 50/100, +1 level every 10 minutes
  (server tournament clock, never the browser clock).
- Action timer: 20 seconds per turn. On timeout: Check if legal, else Fold.
- Reconnect grace: 60 seconds; chip balance and seat survive disconnect.
- Server authoritative: the client never decides winners, cards, or chip
  balances. Every action is validated server-side (turn, chips, rules).

## 2. Hand state machine

```text
WAITING → PRE_FLOP → FLOP → TURN → RIVER → SHOWDOWN → HAND_COMPLETED → NEXT_HAND
```

- If only one player remains unfolded, the hand ends immediately and that
  player takes the pot without revealing community cards.
- A player action is processed at most once per turn (idempotency key /
  action sequence; PRD §10).

## 3. Implemented core (`packages/poker-engine`)

| Module | Contents | Tests |
| --- | --- | --- |
| `cards.ts` | 52-card deck, CSPRNG Fisher–Yates shuffle (`node:crypto`), card labels | `cards.test.ts` |
| `evaluator.ts` | 5-card evaluation, 7-card best hand, hand comparison (incl. wheel straight A-2-3-4-5) | `evaluator.test.ts` |
| `seating.ts` | Balanced table split: ≤ 6/table, sizes differ by ≤ 1, random seats | `seating.test.ts` |
| `blinds.ts` | 8 blind levels (50/100 → 1000/2000), level lookup by elapsed minutes | `blinds-points.test.ts` |
| `betting.ts` | Betting rounds: turn order, legal actions per street (Fold / Check / Call / Bet / Raise / All-in), min-raise + short all-in reopen rules, server-side validation (`BettingError` codes), immutable `applyAction`, `advanceStreet` | `betting.test.ts` |
| `pots.ts` | Pot manager: main pot + side pots from total hand contributions (layer algorithm), split-pot distribution with odd chips clockwise from after the button, showdown awards via `bestHandFrom7`/`compareHands`, early-win award, pot-conservation check, `potsFromBettingRound` bridge from betting rounds | `pots.test.ts` |
| `points.ts` | Fixed ranking points (100 / 80 / 65 / 55 / 45 / 30 / 20 / 10) | `blinds-points.test.ts` |

Run: `npm test` (Node ≥ 22, no dependencies, `node:test`).

## 4. Still to build (see ENG-* issues)

- **Showdown** — reveal order, winner determination via `bestHandFrom7`,
  tie handling.
- **Hand state machine** — transitions above, timers, auto Check/Fold,
  elimination, final-table merge (re-balance only between hands).
- **Game state views** — public state (community cards, pots, balances)
  vs private state (own hole cards only; deck order never leaves the server).

## 5. Fairness invariants (must hold in every test)

- Deck order is generated with a CSPRNG and never sent to any client.
- No API or socket event can change a chip balance from the client.
- One user = at most one active seat per tournament; chip balance never negative.
- Tournament results are recorded exactly once; points only after Completed.
