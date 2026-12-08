'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  BLACKJACK_BETTING_TIMEOUT_MS,
  blackjackActionAmountText,
  blackjackDeadlineRemainingMs,
  blackjackOutcomeLabel,
  blackjackPhaseLabel,
  blackjackSeatName,
  blackjackStatusLabel,
  canBetBlackjack,
  canDealBlackjack,
  clampBlackjackBet,
  hiddenCardCount,
  hiddenDealerCardCount,
  isMyBlackjackTurn,
  mergePublicHand,
  myBlackjackPlayer,
  myBlackjackSeat,
  newBettors,
  type BlackjackHandDetail,
  type BlackjackHandHistoryPage,
  type BlackjackHandView,
  type BlackjackPlayerStats,
  type BlackjackProfile,
  type BlackjackSnapshot,
  type BlackjackTableView,
} from '@/lib/blackjack-table';
import {
  appendChatMessage,
  displayName,
  formatCard,
  isRedSuit,
  replaceChatHistory,
  seatPosition,
  type Card,
  type ChatMessage,
} from '@/lib/poker-table';

/**
 * XB-05 — blackjack table UI (docs/api-contract.md §1.11 + §2 XB-04).
 *
 * A live xì rách table: seats around the felt, the dealer (a player at
 * the table, never a bot) with a DEALER badge, the dealer's up card +
 * one card back until the reveal, each player's cards (only your own
 * before the reveal — the server never sends another player's cards),
 * a bet slider (min–max), Hit / Stand, a 20s betting window and a 20s
 * turn timer. The socket is the same gateway XB-04 built: JWT auth on
 * connect, `blackjack:state` snapshots, `blackjack:action_updated`
 * broadcasts, `blackjack:reconnect` after a dropped socket. The server
 * stays authoritative — the panels only offer what the snapshot
 * allows, and every bet / deal / action is re-validated server-side
 * (a rejection surfaces the server's error code).
 *
 * Layout reuses the poker table frame (`PokerTable.tsx`): the felt in
 * the main column, the action panel + activity feed in the side column.
 *
 * XB-08 — the side column also holds the table chat (scope
 * `blackjack`, same `ChatMessage` shape + helpers as poker chat) and,
 * for admins, the table controls: close the table (bets refunded,
 * seats paid out) and kick a seated player.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const TOKEN_KEY = 'cpc_token';

type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'error';

interface AckResponse {
  ok: boolean;
  error?: string;
  message?: string;
  duplicate?: boolean;
  reconnected?: boolean;
  graceRemainingMs?: number;
  hand?: BlackjackHandView;
}

function isAck(value: unknown): value is AckResponse {
  return typeof value === 'object' && value !== null && 'ok' in value;
}

function formatCountdown(ms: number): string {
  return `${Math.ceil(ms / 1000)}s`;
}

/** Friendly wording for the REST bet/join/leave error codes (XB-03). */
function blackjackErrorMessage(errorCode: string | undefined): string {
  switch (errorCode) {
    case 'already_seated':
      return 'You already have a seat at this table.';
    case 'table_closed':
      return 'This table is closed.';
    case 'table_full':
      return 'This table is full.';
    case 'insufficient_wallet':
      return 'Not enough chips in your wallet.';
    case 'buy_in_too_small':
      return 'The buy-in is below this table’s minimum bet.';
    case 'not_seated':
      return 'You do not have a seat at this table.';
    case 'has_active_bet':
      return 'You still have a bet in the open hand — wait for it to settle.';
    case 'dealer_of_active_hand':
      return 'You are dealing the open hand — wait for it to settle.';
    case 'dealer_cannot_bet':
      return 'The dealer cannot bet in their own hand.';
    case 'bet_out_of_range':
      return 'That bet is outside this table’s min–max range.';
    case 'insufficient_seat_chips':
      return 'Your seat does not hold that many chips.';
    case 'already_bet':
      return 'You already bet in this hand.';
    case 'betting_closed':
      return 'Betting is closed for this hand.';
    case 'no_eligible_dealer':
      return 'Nobody at the table can deal this hand (the dealer needs at least 5× the max bet).';
    case 'validation_error':
      return 'Check the amounts and try again.';
    default:
      return 'Something went wrong — try again.';
  }
}

interface FeedEntry {
  key: number;
  text: string;
  time: string;
}

interface DisconnectInfo {
  userId: string;
  graceEndsAt: string;
}

function CardView({ card, large }: Readonly<{ card: Card; large?: boolean }>) {
  return (
    <span
      className={`inline-flex items-center justify-center rounded-md border bg-white font-semibold shadow-sm ${
        large ? 'h-20 w-14 text-xl' : 'h-12 w-9 text-base'
      } ${isRedSuit(card.suit) ? 'text-red-700' : 'text-slate-900'}`}
    >
      {formatCard(card)}
    </span>
  );
}

function CardBack({ large }: Readonly<{ large?: boolean }>) {
  return (
    <span
      aria-label="Face-down card"
      className={`inline-flex items-center justify-center rounded-md border border-border bg-surface-raised shadow-sm ${
        large ? 'h-20 w-14' : 'h-12 w-9'
      }`}
    >
      <span className="text-text-muted">♠</span>
    </span>
  );
}

export default function BlackjackTable({ tableId }: Readonly<{ tableId: string }>) {
  const [hasToken, setHasToken] = useState<boolean | null>(null);
  const [me, setMe] = useState<BlackjackProfile | null>(null);
  const [walletBalance, setWalletBalance] = useState<number | null>(null);
  const [profiles, setProfiles] = useState<Map<string, BlackjackProfile>>(new Map());
  const [snapshot, setSnapshot] = useState<BlackjackSnapshot | null>(null);
  const [connection, setConnection] = useState<ConnectionStatus>('connecting');
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [disconnected, setDisconnected] = useState<Map<string, DisconnectInfo>>(new Map());
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [betState, setBetState] = useState({ key: 'no-hand', value: '' });
  const [buyInState, setBuyInState] = useState({ key: tableId, value: '' });
  const [topUpState, setTopUpState] = useState({ key: tableId, value: '' });
  const [betBusy, setBetBusy] = useState(false);
  const [topUpBusy, setTopUpBusy] = useState(false);
  const [joinBusy, setJoinBusy] = useState(false);
  const [leaveBusy, setLeaveBusy] = useState(false);
  const [dealing, setDealing] = useState(false);
  const [leftTable, setLeftTable] = useState(false);
  const [leftInfo, setLeftInfo] = useState<string | null>(null);
  // XB-06 — hand history + personal stats for this table.
  const [history, setHistory] = useState<BlackjackHandHistoryPage | null>(null);
  const [stats, setStats] = useState<BlackjackPlayerStats | null>(null);
  const [expandedHandId, setExpandedHandId] = useState<string | null>(null);
  const [handDetail, setHandDetail] = useState<BlackjackHandDetail | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  // XB-08 — table chat (scope `blackjack`) + admin controls.
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [chatDraft, setChatDraft] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatSending, setChatSending] = useState(false);
  const [mutedUsers, setMutedUsers] = useState<ReadonlySet<string>>(new Set());
  const [tableClosedNotice, setTableClosedNotice] = useState<string | null>(null);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);

  const CHAT_MAX_LENGTH = 500;

  const socketRef = useRef<Socket | null>(null);
  const joinedRef = useRef(false);
  const feedKeyRef = useRef(0);
  const actionTimeoutRef = useRef<number | null>(null);
  const chatTimeoutRef = useRef<number | null>(null);

  const hand = snapshot?.hand ?? null;
  const table: BlackjackTableView | null = snapshot?.table ?? null;
  const myId = me?.id ?? null;

  // Ref mirrors so socket callbacks (subscribed once) always see fresh
  // names instead of the first render's empty profiles.
  const profilesRef = useRef<Map<string, BlackjackProfile>>(new Map());
  profilesRef.current = profiles;
  const myIdRef = useRef<string | null>(null);
  myIdRef.current = myId;
  const tableRef = useRef<BlackjackTableView | null>(null);
  tableRef.current = table;
  const snapshotRef = useRef<BlackjackSnapshot | null>(null);
  snapshotRef.current = snapshot;
  const myPlayer = myBlackjackPlayer(hand, myId);
  const mySeat = myBlackjackSeat(table, myId);
  const isAdmin = me?.role === 'ADMIN';
  const isSpectator = mySeat === null && isAdmin;
  // XB-08 — muted in this table's chat (from `chat:muted` events).
  const amMuted = myId !== null && mutedUsers.has(myId);
  const isMyTurn = isMyBlackjackTurn(hand, myId);
  const canBet = canBetBlackjack(table, hand, myId);
  const canDeal = canDealBlackjack(table, hand, myId);
  const bettingRemaining =
    hand?.phase === 'BETTING'
      ? blackjackDeadlineRemainingMs(hand.bettingDeadlineMs, clockOffsetMs, now)
      : null;
  const turnRemaining =
    hand?.phase === 'PLAYING' && hand.currentPlayerUserId !== null
      ? blackjackDeadlineRemainingMs(hand.turnDeadlineMs, clockOffsetMs, now)
      : null;
  const betKey =
    hand === null
      ? table === null
        ? 'no-hand'
        : `table:${table.id}`
      : `${hand.handNumber}:${hand.phase}`;
  const maxAffordableBet = mySeat !== null && table !== null ? Math.min(table.maxBet, mySeat.chipBalance) : 0;

  function pushFeed(text: string) {
    feedKeyRef.current += 1;
    const entry: FeedEntry = {
      key: feedKeyRef.current,
      text,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    };
    setFeed((prev) => [entry, ...prev].slice(0, 10));
  }

  // The bet resets to the table minimum whenever a new hand (or the
  // betting phase) starts — adjusted during render, the documented
  // "adjusting state when a prop changes" pattern.
  const defaultBet = table !== null && maxAffordableBet >= table.minBet ? String(table.minBet) : '';
  if (betState.key !== betKey) {
    setBetState({ key: betKey, value: defaultBet });
  }
  const betValue = betState.key === betKey ? betState.value : defaultBet;
  function setBetValue(value: string) {
    setBetState({ key: betKey, value });
  }
  // The buy-in defaults to 5,000 chips (or the whole wallet when it
  // holds less), never below the table minimum.
  const defaultBuyIn =
    table !== null && walletBalance !== null
      ? String(Math.max(table.minBet, Math.min(5000, walletBalance)))
      : '';
  if (buyInState.key !== tableId) {
    setBuyInState({ key: tableId, value: defaultBuyIn });
  }
  const buyInValue = buyInState.key === tableId ? buyInState.value : defaultBuyIn;
  const defaultTopUp = mySeat !== null && table !== null ? String(Math.max(table.minBet, 1000)) : '';
  if (topUpState.key !== tableId) {
    setTopUpState({ key: tableId, value: defaultTopUp });
  }
  const topUpValue = topUpState.key === tableId ? topUpState.value : defaultTopUp;

  // Tick the betting / turn timers and the grace countdowns.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);

  /**
   * XB-06 — history + personal stats for this table. Settled hands
   * only (the server never lists an open hand), refreshed after every
   * settle so the panels show real numbers, not the live snapshot.
   * Failures are silent — the table still works without them.
   * Declared before the socket effect: the effect's deps list it,
   * and a `const` declared below the effect would be in TDZ when the
   * deps array is evaluated during render.
   */
  const loadHistoryAndStats = useCallback(async () => {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) return;
    try {
      const historyRes = await fetch(
        `${API_URL}/api/blackjack/tables/${tableId}/history?limit=10`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      if (historyRes.ok) {
        const page = (await historyRes.json()) as BlackjackHandHistoryPage;
        setHistory(page);
        // Profiles ride along with history entries — fold them into
        // the seat-name map, so the results banner can name players
        // even when the profile fetch missed them (live XB-06: the
        // banner showed "Seat ?" after a settle).
        setProfiles((prev) => {
          const next = new Map(prev);
          for (const entry of page.hands) {
            if (entry.dealer) next.set(entry.dealer.id, entry.dealer);
            for (const player of entry.players) {
              if (player.user) next.set(player.user.id, player.user);
            }
          }
          return next;
        });
      }
    } catch {
      // History is display-only.
    }
    try {
      const statsRes = await fetch(
        `${API_URL}/api/blackjack/me/stats?tableId=${tableId}`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      if (statsRes.ok) {
        setStats((await statsRes.json()) as BlackjackPlayerStats);
      }
    } catch {
      // Stats are display-only.
    }
  }, [tableId]);

  // Socket lifecycle: connect with the JWT, join the table, and resume
  // with `blackjack:reconnect` when the socket drops and comes back
  // (XB-04). All state updates happen inside socket callbacks, never
  // synchronously in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) {
      Promise.resolve().then(() => setHasToken(false));
      return;
    }
    const authToken: string = token;
    Promise.resolve().then(() => setHasToken(true));

    const socket = io(API_URL, { auth: { token: authToken } });
    socketRef.current = socket;

    function applySnapshot(next: BlackjackSnapshot) {
      // Announce bets by other players: their bets arrive only as a
      // state push (the gateway has no bet event), so diff the BETTING
      // players against the last snapshot. My own bet is already
      // logged by submitBet.
      const prevHand = snapshotRef.current?.hand ?? null;
      for (const bettor of newBettors(prevHand, next.hand)) {
        if (bettor.userId !== myIdRef.current) {
          pushFeed(`${nameOf(bettor.userId)} bet ${bettor.bet.toLocaleString()}`);
        }
      }
      setClockOffsetMs(Date.parse(next.serverTime) - Date.now());
      setSnapshot(next);
      // XB-06 — a snapshot whose hand just settled is now history:
      // refresh the panels here too, not only on the
      // `blackjack:hand_completed` broadcast (found live: the panels
      // stayed stale after a settle until reload, while the banner —
      // driven by this same snapshot — updated, so the broadcast had
      // been missed).
      if (next.hand?.phase === 'SETTLED' && prevHand?.phase !== 'SETTLED') {
        void loadHistoryAndStats();
      }
      // A seat we have no profile for joined — refresh the lobby data.
      const unknown = next.table.seats.some((seat) => !profilesRef.current.has(seat.userId));
      if (unknown) {
        void refreshProfiles(authToken);
      }
    }

    async function refreshProfiles(authToken: string) {
      try {
        const res = await fetch(`${API_URL}/api/blackjack/tables/${tableId}`, {
          headers: { authorization: `Bearer ${authToken}` },
        });
        if (!res.ok) return;
        const body = (await res.json()) as BlackjackTableView;
        const next = new Map<string, BlackjackProfile>();
        for (const seat of body.seats) {
          if (seat.user) next.set(seat.userId, seat.user);
        }
        setProfiles(next);
      } catch {
        // Profiles are display-only; the table still works without them.
      }
    }

    /**
     * A viewer without a seat cannot join the socket room, so the
     * snapshot never arrives — fetch the table over REST instead, with
     * no live hand, so the buy-in form can render. Joining over REST
     * re-emits `blackjack:join_table`, which then delivers the live
     * snapshot.
     */
    async function loadTableForJoin(authToken: string) {
      try {
        const res = await fetch(`${API_URL}/api/blackjack/tables/${tableId}`, {
          headers: { authorization: `Bearer ${authToken}` },
        });
        if (!res.ok) {
          setJoinError('Could not load this table');
          return;
        }
        const body = (await res.json()) as BlackjackTableView;
        setSnapshot({ table: body, hand: null, serverTime: new Date().toISOString() });
        const next = new Map<string, BlackjackProfile>();
        for (const seat of body.seats) {
          if (seat.user) next.set(seat.userId, seat.user);
        }
        setProfiles(next);
      } catch {
        setJoinError('Could not load this table');
      }
    }

    socket.on('connect', () => {
      setConnection('connected');
      setConnectionError(null);
      const payload = { tableId };
      const ack = (res: unknown) => {
        if (isAck(res) && res.ok) {
          joinedRef.current = true;
          if (res.reconnected !== undefined) {
            pushFeed(
              res.reconnected
                ? `Reconnected — grace had ${Math.max(0, Math.round((res.graceRemainingMs ?? 0) / 1000))}s left`
                : 'Reconnected to the table',
            );
          }
        } else if (isAck(res)) {
          if (res.error === 'not_seated') {
            // Not seated yet — not a dead end: load the table over REST
            // so the buy-in form renders instead of an error screen.
            // (Found live in XB-05 QA: the creator landed here with only
            // a Retry button and no way to take a seat.)
            void loadTableForJoin(authToken);
          } else {
            setJoinError(res.message ?? res.error ?? 'Could not join the table');
          }
        }
      };
      if (joinedRef.current) {
        socket.emit('blackjack:reconnect', payload, ack);
      } else {
        socket.emit('blackjack:join_table', payload, ack);
      }
    });

    socket.on('disconnect', () => {
      setConnection('reconnecting');
    });

    socket.on('connect_error', (err: Error) => {
      setConnection('error');
      setConnectionError(err.message === 'unauthorized' ? 'Sign-in expired — sign in again and reload.' : err.message);
    });

    socket.on('blackjack:state', (payload: unknown) => {
      const snap = payload as BlackjackSnapshot;
      if (!snap || typeof snap !== 'object' || !('table' in snap)) return;
      applySnapshot(snap);
    });

    socket.on('blackjack:hand_started', (payload: unknown) => {
      const data = payload as { handNumber: number; hand: BlackjackHandView; serverTime: string };
      if (!data || typeof data !== 'object' || !data.hand) return;
      setClockOffsetMs(Date.parse(data.serverTime) - Date.now());
      setSnapshot((prev) => {
        if (prev === null) return prev;
        return { ...prev, hand: mergePublicHand(prev, data.hand), serverTime: data.serverTime };
      });
      pushFeed(`Hand ${data.handNumber} dealt — dealer: ${nameOf(data.hand.dealerUserId)}`);
    });

    socket.on('blackjack:action_updated', (payload: unknown) => {
      const data = payload as {
        handNumber: number;
        action: { playerId: string; type: string };
        hand: BlackjackHandView;
        serverTime: string;
        timeout?: boolean;
      };
      if (!data || typeof data !== 'object' || !data.hand) return;
      setClockOffsetMs(Date.parse(data.serverTime) - Date.now());
      setSnapshot((prev) => {
        if (prev === null) return prev;
        return { ...prev, hand: mergePublicHand(prev, data.hand), serverTime: data.serverTime };
      });
      const label = data.timeout ? `${data.action.type} (auto-stand — time expired)` : data.action.type;
      pushFeed(`${nameOf(data.action.playerId)}: ${label}`);
    });

    socket.on('blackjack:hand_completed', (payload: unknown) => {
      const data = payload as {
        handNumber: number;
        hand: BlackjackHandView;
        results: Array<{ userId: string; outcome: string; net: number }> | null;
        serverTime: string;
      };
      if (!data || typeof data !== 'object' || !data.hand) return;
      setSnapshot((prev) => {
        if (prev === null) return prev;
        return { ...prev, hand: mergePublicHand(prev, data.hand), serverTime: data.serverTime };
      });
      if (data.results && data.results.length > 0) {
        pushFeed(
          `Hand ${data.handNumber} settled — ${data.results
            .map((r) => `${nameOf(r.userId)} ${r.net >= 0 ? '+' : ''}${r.net.toLocaleString()}`)
            .join(', ')}`,
        );
      }
      // XB-06 — the settle is now history: refresh the panels below.
      void loadHistoryAndStats();
    });

    socket.on('blackjack:player_disconnected', (payload: unknown) => {
      const data = payload as { userId: string; graceEndsAt: string };
      if (!data || typeof data !== 'object') return;
      setDisconnected((prev) => new Map(prev).set(data.userId, { userId: data.userId, graceEndsAt: data.graceEndsAt }));
      pushFeed(`${nameOf(data.userId)} disconnected — 60s grace to reconnect`);
    });

    socket.on('blackjack:player_reconnected', (payload: unknown) => {
      const data = payload as { userId: string };
      if (!data || typeof data !== 'object') return;
      setDisconnected((prev) => {
        const next = new Map(prev);
        next.delete(data.userId);
        return next;
      });
      pushFeed(`${nameOf(data.userId)} reconnected`);
    });

    // XB-08 — table chat (CHAT-01/02, scope `blackjack`): history on
    // join replaces the list; a new message appends (deduped by id —
    // the sender gets both the ack and the broadcast); `chat:muted`
    // keeps the muted set in sync.
    socket.on('chat:history', (payload: unknown) => {
      const data = payload as { scope: string; scopeId: string; messages: ChatMessage[] };
      if (!data || typeof data !== 'object' || !Array.isArray(data.messages)) return;
      if (data.scope === 'blackjack' && data.scopeId === tableId) {
        setChat(replaceChatHistory(data.messages));
      }
    });

    socket.on('chat:new_message', (payload: unknown) => {
      const message = payload as ChatMessage;
      if (!message || typeof message !== 'object' || typeof message.id !== 'string') return;
      if (message.scope === 'blackjack' && message.scopeId === tableId) {
        setChat((prev) => appendChatMessage(prev, message));
      }
    });

    socket.on('chat:muted', (payload: unknown) => {
      const data = payload as { scope: string; scopeId: string; userId: string; muted: boolean };
      if (!data || typeof data !== 'object' || typeof data.userId !== 'string') return;
      if (data.scope !== 'blackjack' || data.scopeId !== tableId) return;
      setMutedUsers((prev) => {
        const next = new Set(prev);
        if (data.muted) next.add(data.userId);
        else next.delete(data.userId);
        return next;
      });
    });

    // XB-08 — an admin closed this table over REST: the bets were
    // refunded and the seats paid out server-side; mark the snapshot
    // closed so the betting UI goes quiet, and say so in the feed.
    socket.on('blackjack:table_closed', (payload: unknown) => {
      const data = payload as { tableId: string };
      if (!data || typeof data !== 'object' || data.tableId !== tableId) return;
      setSnapshot((prev) =>
        prev === null ? prev : { ...prev, table: { ...prev.table, status: 'CLOSED' } },
      );
      setTableClosedNotice('An admin closed this table — bets were refunded and seats paid out.');
      pushFeed('An admin closed this table');
    });

    // XB-08 — an admin kicked a player: if it is me, leave the room
    // and say so (the `leftTable` screen reuses the leave message);
    // otherwise just note it — the fresh state follows.
    socket.on('blackjack:player_kicked', (payload: unknown) => {
      const data = payload as { tableId: string; userId: string };
      if (!data || typeof data !== 'object' || data.tableId !== tableId) return;
      if (data.userId === myIdRef.current) {
        const kickedSocket = socketRef.current;
        if (kickedSocket) {
          kickedSocket.emit('blackjack:leave_table', { tableId });
          kickedSocket.disconnect();
        }
        setLeftInfo('An admin removed you from this table — your seat chips were returned to your wallet.');
        setLeftTable(true);
      } else {
        pushFeed(`${nameOf(data.userId)} was removed from the table by an admin`);
      }
    });

    socket.on('gateway:error', (payload: unknown) => {
      const data = payload as { error?: string; message?: string };
      pushFeed(`Error: ${data?.message ?? data?.error ?? 'unknown error'}`);
    });

    // Profiles (display names) come from the REST lobby route: the
    // snapshot's seats carry no profile, only the user id.
    void refreshProfiles(authToken);

    return () => {
      socket.disconnect();
      socketRef.current = null;
      joinedRef.current = false;
    };
    // `nameOf` reads names through ref mirrors (see above), so the
    // socket stays subscribed while profiles load — re-subscribing on
    // every profile change would drop the live game.
    // `loadHistoryAndStats` is a useCallback over `tableId`, so its
    // identity only changes with the table (XB-06).
  }, [tableId, loadHistoryAndStats]);

  // The caller's identity (id + role) and chip wallet.
  useEffect(() => {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) return;
    fetch(`${API_URL}/api/users/me`, { headers: { authorization: `Bearer ${token}` } })
      .then((res) => {
        if (!res.ok) return;
        return res.json() as Promise<BlackjackProfile & { chipBalance: number }>;
      })
      .then((user) => {
        if (user) {
          setMe(user);
          setWalletBalance(user.chipBalance);
        }
      })
      .catch(() => undefined);
  }, []);

  function nameOf(userId: string): string {
    if (userId === myIdRef.current) return 'You';
    const profile = profilesRef.current.get(userId);
    return profile
      ? displayName(profile)
      : `Seat ${tableRef.current?.seats.find((s) => s.userId === userId)?.seatNumber ?? '?'}`;
  }

  async function toggleHandDetail(handId: string) {
    if (expandedHandId === handId) {
      setExpandedHandId(null);
      setHandDetail(null);
      return;
    }
    setExpandedHandId(handId);
    setHandDetail(null);
    setDetailBusy(true);
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) {
      setDetailBusy(false);
      return;
    }
    try {
      const res = await fetch(`${API_URL}/api/blackjack/tables/${tableId}/history/${handId}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setHandDetail((await res.json()) as BlackjackHandDetail);
      }
    } catch {
      // The row stays collapsed to its summary.
    } finally {
      setDetailBusy(false);
    }
  }

  // XB-06 — load history + stats once the table is known.
  // Deferred (like the socket effect's setHasToken): calling the
  // loader synchronously here would set state inside the effect
  // (react-hooks/set-state-in-effect).
  useEffect(() => {
    void Promise.resolve().then(() => loadHistoryAndStats());
  }, [loadHistoryAndStats]);

  async function restCall(path: string, body: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) return { ok: false, error: 'unauthorized' };
    try {
      const res = await fetch(`${API_URL}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        return { ok: false, error: data?.error };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'network' };
    }
  }

  async function submitBet() {
    if (!table || !mySeat) return;
    const amount = Number.parseInt(betValue, 10);
    const clamped = clampBlackjackBet(amount, table, mySeat.chipBalance);
    if (clamped <= 0) {
      setActionError('Your seat does not hold the minimum bet — top up or leave and rejoin.');
      return;
    }
    if (clamped !== amount) setBetValue(String(clamped));
    setActionError(null);
    setBetBusy(true);
    const result = await restCall(`/api/blackjack/tables/${tableId}/bet`, { amount: clamped });
    setBetBusy(false);
    if (!result.ok) {
      setActionError(result.error === 'network' ? 'Could not reach the server — try again.' : blackjackErrorMessage(result.error));
      return;
    }
    pushFeed(`You bet ${clamped.toLocaleString()}`);
    // The gateway arms the betting timer on the REST bet and broadcasts
    // the fresh state — the snapshot below arrives on its own.
  }

  function dealHand() {
    const socket = socketRef.current;
    if (!socket || dealing) return;
    setActionError(null);
    setDealing(true);
    socket.emit('blackjack:deal', { tableId }, (res: unknown) => {
      setDealing(false);
      if (isAck(res) && !res.ok) {
        setActionError(res.message ?? res.error ?? 'Could not deal the hand');
      }
    });
  }

  function submitAction(action: 'hit' | 'stand') {
    const socket = socketRef.current;
    if (!socket || !hand || actionPending) return;
    setActionError(null);
    setActionPending(true);
    if (actionTimeoutRef.current !== null) window.clearTimeout(actionTimeoutRef.current);
    actionTimeoutRef.current = window.setTimeout(() => {
      setActionPending(false);
      setActionError('No response from the server — try again.');
    }, 5000);
    socket.emit(
      'blackjack:action',
      { tableId, action, idempotencyKey: crypto.randomUUID() },
      (res: unknown) => {
        if (actionTimeoutRef.current !== null) {
          window.clearTimeout(actionTimeoutRef.current);
          actionTimeoutRef.current = null;
        }
        setActionPending(false);
        if (isAck(res) && !res.ok) {
          setActionError(res.message ?? res.error ?? 'Action rejected');
        } else if (isAck(res) && res.hand) {
          // The ack carries my private view at once; the broadcast
          // state that follows confirms it.
          setSnapshot((prev) => (prev === null ? prev : { ...prev, hand: res.hand ?? null }));
        }
      },
    );
  }

  async function joinTable() {
    if (!table) return;
    const amount = Number.parseInt(buyInValue, 10);
    if (!Number.isFinite(amount) || amount <= 0) {
      setActionError('Enter a buy-in amount first.');
      return;
    }
    setActionError(null);
    setJoinBusy(true);
    const result = await restCall(`/api/blackjack/tables/${tableId}/join`, { buyIn: amount });
    setJoinBusy(false);
    if (!result.ok) {
      setActionError(result.error === 'network' ? 'Could not reach the server — try again.' : blackjackErrorMessage(result.error));
      return;
    }
    setWalletBalance((prev) => (prev === null ? prev : prev - amount));
    // Re-join over the socket so the snapshot picks up the new seat.
    socketRef.current?.emit('blackjack:join_table', { tableId }, (res: unknown) => {
      if (isAck(res) && res.ok) joinedRef.current = true;
    });
    pushFeed(`You bought in for ${amount.toLocaleString()}`);
  }

  async function topUp() {
    const amount = Number.parseInt(topUpValue, 10);
    if (!Number.isFinite(amount) || amount <= 0) {
      setActionError('Enter a top-up amount first.');
      return;
    }
    setActionError(null);
    setTopUpBusy(true);
    const result = await restCall(`/api/blackjack/tables/${tableId}/topup`, { amount });
    setTopUpBusy(false);
    if (!result.ok) {
      setActionError(result.error === 'network' ? 'Could not reach the server — try again.' : blackjackErrorMessage(result.error));
      return;
    }
    setWalletBalance((prev) => (prev === null ? prev : prev - amount));
    pushFeed(`You topped up ${amount.toLocaleString()}`);
  }

  async function leaveTable() {
    setActionError(null);
    setLeaveBusy(true);
    const token = window.localStorage.getItem(TOKEN_KEY);
    let refunded: number | null = null;
    let failed: string | undefined;
    if (token !== null) {
      try {
        const res = await fetch(`${API_URL}/api/blackjack/tables/${tableId}/leave`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = (await res.json()) as { refundedChips: number; walletBalance: number };
          refunded = data.refundedChips;
          setWalletBalance(data.walletBalance);
        } else {
          const data = (await res.json().catch(() => null)) as { error?: string } | null;
          failed = data?.error;
        }
      } catch {
        failed = 'network';
      }
    }
    setLeaveBusy(false);
    if (failed) {
      setActionError(failed === 'network' ? 'Could not reach the server — try again.' : blackjackErrorMessage(failed));
      return;
    }
    const socket = socketRef.current;
    if (socket) {
      socket.emit('blackjack:leave_table', { tableId });
      socket.disconnect();
    }
    setLeftInfo(
      refunded !== null
        ? `You left the table — ${refunded.toLocaleString()} chips returned to your wallet.`
        : 'You left the table.',
    );
    setLeftTable(true);
  }

  // XB-08 — send one chat message to this table (scope `blackjack`).
  // The server snapshots the display name + avatar, enforces the
  // 500-char limit, the mute and the rate limit; a rejection surfaces
  // the server's message. The broadcast echoes it back, deduped by id.
  function sendChat() {
    const socket = socketRef.current;
    const text = chatDraft.trim();
    if (!socket || text.length === 0 || chatSending) return;
    setChatError(null);
    setChatSending(true);
    if (chatTimeoutRef.current !== null) window.clearTimeout(chatTimeoutRef.current);
    chatTimeoutRef.current = window.setTimeout(() => {
      setChatSending(false);
      setChatError('No response from the server — try again.');
    }, 5000);
    socket.emit('chat:send', { scope: 'blackjack', scopeId: tableId, text }, (res: unknown) => {
      if (chatTimeoutRef.current !== null) {
        window.clearTimeout(chatTimeoutRef.current);
        chatTimeoutRef.current = null;
      }
      setChatSending(false);
      if (isAck(res) && !res.ok) {
        if (res.error === 'muted') {
          setMutedUsers((prev) => new Set(prev).add(myIdRef.current ?? ''));
        }
        setChatError(res.message ?? res.error ?? 'Could not send the message');
      } else {
        setChatDraft('');
      }
    });
  }

  // XB-08 — admin mute/unmute for one player in this table's chat
  // (CHAT-02, same as poker). The server broadcasts `chat:muted`,
  // which updates the muted set above.
  function toggleMute(userId: string) {
    const socket = socketRef.current;
    if (!socket || !isAdmin) return;
    socket.emit(
      'chat:mute',
      { scope: 'blackjack', scopeId: tableId, userId, muted: !mutedUsers.has(userId) },
      (res: unknown) => {
        if (isAck(res) && !res.ok) {
          setChatError(res.message ?? res.error ?? 'Could not change the mute');
        }
      },
    );
  }

  // XB-08 — admin closes this table: the open hand is cancelled
  // (bets refunded), every seat is paid out, the table becomes
  // CLOSED. The gateway tells the room (`blackjack:table_closed`).
  async function closeTableAsAdmin() {
    if (!isAdmin || adminBusy) return;
    setAdminError(null);
    setAdminBusy(true);
    const token = window.localStorage.getItem(TOKEN_KEY);
    let failed: string | undefined;
    let refundedTotal = 0;
    if (token !== null) {
      try {
        const res = await fetch(`${API_URL}/api/admin/blackjack/tables/${tableId}/close`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = (await res.json()) as {
            refundedSeats: Array<{ userId: string; refundedChips: number }>;
          };
          refundedTotal = data.refundedSeats.reduce((sum, seat) => sum + seat.refundedChips, 0);
        } else {
          const data = (await res.json().catch(() => null)) as { error?: string } | null;
          failed = data?.error;
        }
      } catch {
        failed = 'network';
      }
    } else {
      failed = 'unauthorized';
    }
    setAdminBusy(false);
    if (failed) {
      setAdminError(
        failed === 'network'
          ? 'Could not reach the server — try again.'
          : failed === 'table_closed'
            ? 'This table is already closed.'
            : 'Could not close the table — try again.',
      );
      return;
    }
    setTableClosedNotice(
      `You closed this table — ${refundedTotal.toLocaleString()} chips returned to players.`,
    );
    pushFeed('You closed this table');
  }

  // XB-08 — admin kicks one seated player: their seat chips go back
  // to their wallet. Refused mid-hand (bet in the open hand, or
  // dealing it) — close the table instead.
  async function kickPlayerAsAdmin(userId: string) {
    if (!isAdmin || adminBusy) return;
    setAdminError(null);
    setAdminBusy(true);
    const result = await restCall(`/api/admin/blackjack/tables/${tableId}/kick`, { userId });
    setAdminBusy(false);
    if (!result.ok) {
      setAdminError(
        result.error === 'network'
          ? 'Could not reach the server — try again.'
          : result.error === 'has_active_bet'
            ? 'That player still has a bet in the open hand — close the table instead.'
            : result.error === 'dealer_of_active_hand'
              ? 'That player is dealing the open hand — close the table instead.'
              : 'Could not remove that player — try again.',
      );
      return;
    }
    pushFeed(`${nameOf(userId)} was removed from the table`);
  }

  if (hasToken === null) {
    return <p className="text-sm text-text-muted">Loading the table…</p>;
  }

  if (!hasToken) {
    return (
      <div className="rounded-lg border border-border bg-surface p-5">
        <h2 className="mb-2 text-base font-semibold">Sign in to play</h2>
        <p className="text-sm text-text-muted">
          Blackjack needs you to be signed in.{' '}
          <a href="/" className="font-medium text-primary-hover hover:underline">
            Sign in on the dashboard
          </a>
          , then come back here.
        </p>
      </div>
    );
  }

  if (leftTable) {
    return (
      <div className="rounded-lg border border-border bg-surface p-5">
        <h2 className="mb-2 text-base font-semibold">You left the table</h2>
        <p className="text-sm text-text-muted">{leftInfo ?? 'Your chips were returned to your wallet.'}</p>
        <a
          href="/blackjack"
          className="mt-4 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
        >
          Back to the blackjack lobby
        </a>
      </div>
    );
  }

  if (joinError !== null) {
    return (
      <div className="rounded-lg border border-border bg-surface p-5">
        <p className="text-sm text-danger">{joinError}</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-4 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
        >
          Retry
        </button>
      </div>
    );
  }

  if (snapshot === null || table === null) {
    return <p className="text-sm text-text-muted">Joining table…</p>;
  }

  // Seats ordered so the viewer sits at the bottom centre (index 0);
  // spectators keep seat-number order.
  const orderedSeats = [...table.seats].sort((a, b) => a.seatNumber - b.seatNumber);
  if (mySeat !== null) {
    const myIndex = orderedSeats.findIndex((s) => s.userId === myId);
    if (myIndex > 0) {
      const rotated = [...orderedSeats.slice(myIndex), ...orderedSeats.slice(0, myIndex)];
      orderedSeats.splice(0, orderedSeats.length, ...rotated);
    }
  }
  const dealer = hand?.dealer ?? null;
  const dealerIsMe = dealer !== null && dealer.userId === myId;
  // The results banner, derived from the hand view itself: a player
  // who joins after the settle still sees it.
  const settledResults = hand !== null && hand.phase === 'SETTLED' ? (hand.results ?? []) : [];

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {table.name} · Blackjack
          </h1>
          <p className="mt-1 text-sm text-text-muted">
            {table.status}
            {' · '}Bets {table.minBet.toLocaleString()}–{table.maxBet.toLocaleString()}
            {hand ? ` · Hand ${hand.handNumber} · ${blackjackPhaseLabel(hand.phase)}` : ' · No hand yet'}
            {mySeat !== null ? ` · Your seat holds ${mySeat.chipBalance.toLocaleString()} chips` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
              connection === 'connected'
                ? 'bg-success/15 text-success'
                : connection === 'reconnecting'
                  ? 'bg-warning/15 text-warning'
                  : 'bg-danger/15 text-danger'
            }`}
          >
            {connection === 'connected' ? 'Live' : connection === 'reconnecting' ? 'Reconnecting…' : 'Connection error'}
          </span>
          {connectionError !== null && <span className="text-xs text-danger">{connectionError}</span>}
          <a
            href="/blackjack"
            className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium transition-colors hover:bg-surface"
          >
            Lobby
          </a>
          {mySeat !== null && (
            <button
              type="button"
              disabled={leaveBusy}
              onClick={leaveTable}
              className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium transition-colors hover:bg-surface disabled:opacity-50"
            >
              Leave table
            </button>
          )}
        </div>
      </div>

      {settledResults.length > 0 && (
        <div className="rounded-lg border border-success/40 bg-success/10 p-4" role="status">
          <p className="text-sm font-semibold">
            Hand {hand?.handNumber} settled —{' '}
            {settledResults
              .map((r) => `${nameOf(r.userId)} ${r.net >= 0 ? '+' : ''}${r.net.toLocaleString()} (${blackjackOutcomeLabel(r.outcome)})`)
              .join(', ')}
          </p>
          <p className="mt-1 text-xs text-text-muted">
            Dealer {nameOf(hand?.dealerUserId ?? '')} shows {dealer?.value ?? '—'}
          </p>
        </div>
      )}

      {tableClosedNotice !== null && (
        <div className="rounded-lg border border-warning/40 bg-warning/10 p-4" role="status">
          <p className="text-sm font-semibold">{tableClosedNotice}</p>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        {/* The table itself — dealer cards and timers stay in the centre. */}
        <section aria-label="Blackjack table" className="relative min-h-[430px] overflow-hidden rounded-2xl border border-border bg-surface-raised p-4">
          {/* Felt */}
          <div className="pointer-events-none absolute inset-6 rounded-[45%] border border-border bg-surface" />
          {/* Dealer cards + timers, always visible in the centre. */}
          <div className="absolute left-1/2 top-1/2 z-10 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-2">
            <p className="text-[11px] uppercase tracking-wide text-text-muted">
              Dealer · {dealer ? nameOf(dealer.userId) : '—'}
              {dealer !== null && dealer.value !== null ? ` · ${dealer.value}` : ''}
            </p>
            <div className="flex items-center gap-1.5" aria-label="Dealer cards">
              {dealer === null || dealer.cardCount === 0 ? (
                <>
                  <span className="inline-flex h-12 w-9 items-center justify-center rounded-md border border-dashed border-border bg-surface/60" />
                  <span className="inline-flex h-12 w-9 items-center justify-center rounded-md border border-dashed border-border bg-surface/60" />
                </>
              ) : (
                <>
                  {(dealer.cards ?? []).map((card, i) => (
                    <CardView key={`dealer-${hand?.handNumber}-${i}`} card={card} />
                  ))}
                  {dealer.upCard !== null && !dealer.cards && <CardView card={dealer.upCard} />}
                  {Array.from({ length: hiddenDealerCardCount(dealer) }).map((_, i) => (
                    <CardBack key={`dealer-back-${i}`} />
                  ))}
                </>
              )}
            </div>
            {bettingRemaining !== null && hand !== null && hand.phase === 'BETTING' && (
              <p
                className={`tabular rounded-full px-3 py-1 text-sm font-semibold ${
                  bettingRemaining <= 5000 ? 'bg-danger/20 text-danger' : 'bg-warning/15 text-warning'
                }`}
                role="timer"
                aria-label={`Betting closes in ${formatCountdown(bettingRemaining)}`}
              >
                Betting closes in {bettingRemaining <= 0 ? '0s — dealing…' : formatCountdown(bettingRemaining)}
              </p>
            )}
            {turnRemaining !== null && hand !== null && hand.currentPlayerUserId !== null && (
              <p
                className={`tabular rounded-full px-3 py-1 text-sm font-semibold ${
                  turnRemaining <= 5000 ? 'bg-danger/20 text-danger' : 'bg-warning/15 text-warning'
                }`}
                role="timer"
                aria-label={`Turn timer: ${formatCountdown(turnRemaining)} remaining`}
              >
                {hand.currentPlayerUserId === myId ? 'Your turn · ' : `${nameOf(hand.currentPlayerUserId)} · `}
                {turnRemaining <= 0 ? 'time up — auto-stand pending' : formatCountdown(turnRemaining)}
              </p>
            )}
            {hand !== null && hand.phase === 'DEALER_PLAY' && (
              <p className="text-xs text-text-muted">Dealer plays…</p>
            )}
          </div>

          {/* Seats around the felt. */}
          {orderedSeats.map((seat, index) => {
            const pos = seatPosition(index, orderedSeats.length);
            const profile = profiles.get(seat.userId);
            const handPlayer = hand?.players.find((p) => p.userId === seat.userId);
            const toAct = hand?.currentPlayerUserId === seat.userId;
            const disc = disconnected.get(seat.userId);
            const graceLeftMs = disc ? Date.parse(disc.graceEndsAt) - (now + clockOffsetMs) : 0;
            const isMe = seat.userId === myId;
            const isDealerSeat = seat.dealer;
            return (
              <div
                key={seat.id}
                className="absolute z-20 flex w-28 -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1"
                style={{ left: `${pos.left}%`, top: `${pos.top}%` }}
              >
                <div
                  className={`flex w-full flex-col items-center rounded-lg border p-2 text-center ${
                    toAct ? 'border-warning bg-surface shadow-[0_0_0_2px_var(--color-warning)]' : 'border-border bg-surface'
                  } ${handPlayer?.status === 'BUST' ? 'opacity-60' : ''}`}
                >
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-sm font-semibold text-white">
                    {(profile?.fullName ?? '?').charAt(0).toUpperCase()}
                  </span>
                  <span className="mt-1 w-full truncate text-xs font-medium">
                    {isMe ? 'YOU' : profile ? displayName(profile) : blackjackSeatName(seat)}
                  </span>
                  <span className="tabular text-xs text-text-muted">
                    {seat.chipBalance.toLocaleString()}
                  </span>
                  {isDealerSeat && (
                    <span className="mt-0.5 rounded-full bg-white px-1.5 text-[10px] font-bold text-black" title="Dealing this table">
                      DEALER
                    </span>
                  )}
                  {handPlayer !== undefined && handPlayer.status !== 'BETTING' && handPlayer.status !== 'PLAYING' && (
                    <span className="mt-0.5 text-[10px] font-medium text-text-muted">
                      {blackjackStatusLabel(handPlayer.status)}
                    </span>
                  )}
                  {disc && (
                    <span className="mt-0.5 rounded-full bg-warning/15 px-1.5 text-[10px] font-medium text-warning">
                      Disconnected · {Math.max(0, Math.ceil(graceLeftMs / 1000))}s grace
                    </span>
                  )}
                  {handPlayer !== undefined && handPlayer.cardCount > 0 && (
                    <span className="mt-1 flex gap-1" aria-label={`${nameOf(seat.userId)}’s cards`}>
                      {(handPlayer.cards ?? []).map((card, i) => (
                        <CardView key={`${hand?.handNumber}-${seat.userId}-${i}`} card={card} />
                      ))}
                      {Array.from({ length: hiddenCardCount(handPlayer) }).map((_, i) => (
                        <CardBack key={`${hand?.handNumber}-${seat.userId}-back-${i}`} />
                      ))}
                    </span>
                  )}
                  {handPlayer !== undefined && handPlayer.value !== null && (
                    <span className="tabular text-xs font-semibold">
                      {handPlayer.value}
                      {handPlayer.status === 'BUST' ? ' — bust' : ''}
                    </span>
                  )}
                </div>
                {handPlayer !== undefined && handPlayer.bet > 0 && (
                  <span className="tabular rounded-full bg-surface px-2 py-0.5 text-[11px] font-semibold">
                    Bet {handPlayer.bet.toLocaleString()}
                  </span>
                )}
              </div>
            );
          })}

          {/* My cards, large and unmistakable, bottom centre. */}
          {myPlayer?.cards && myPlayer.cards.length > 0 && (
            <div className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 flex-col items-center gap-1">
              <span className="text-[11px] uppercase tracking-wide text-text-muted">
                Your cards{myPlayer.value !== null ? ` · ${myPlayer.value}` : ''}
              </span>
              <span className="flex gap-1.5">
                {myPlayer.cards.map((card, i) => (
                  <CardView key={`mine-${i}`} card={card} large />
                ))}
                {Array.from({ length: hiddenCardCount(myPlayer) }).map((_, i) => (
                  <CardBack key={`mine-back-${i}`} large />
                ))}
              </span>
            </div>
          )}
          {dealerIsMe && dealer?.cards && dealer.cards.length > 0 && (
            <div className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 flex-col items-center gap-1">
              <span className="text-[11px] uppercase tracking-wide text-text-muted">
                Your dealer hand{dealer.value !== null ? ` · ${dealer.value}` : ''}
              </span>
              <span className="flex gap-1.5">
                {dealer.cards.map((card, i) => (
                  <CardView key={`dealer-mine-${i}`} card={card} large />
                ))}
              </span>
            </div>
          )}
        </section>

        {/* Side column: action panel, event feed. */}
        <aside className="flex flex-col gap-4">
          <section className="rounded-lg border border-border bg-surface p-4" aria-label="Action panel">
            <h2 className="mb-1 text-base font-semibold">Your move</h2>
            <p className="tabular text-sm text-text-muted">
              {hand !== null
                ? `Hand ${hand.handNumber} · ${blackjackPhaseLabel(hand.phase)}`
                : 'No hand yet'}
              {mySeat !== null ? ` · Seat ${mySeat.chipBalance.toLocaleString()}` : ''}
              {walletBalance !== null ? ` · Wallet ${walletBalance.toLocaleString()}` : ''}
            </p>

            {mySeat === null ? (
              <div className="mt-3">
                {isSpectator ? (
                  <p className="text-sm text-text-muted">
                    You are spectating as admin — join the table to play.
                  </p>
                ) : (
                  <p className="text-sm text-text-muted">You don’t have a seat at this table yet.</p>
                )}
                <div className="mt-3 flex items-center gap-2">
                  <label className="sr-only" htmlFor="buy-in-amount">
                    Buy-in amount
                  </label>
                  <input
                    id="buy-in-amount"
                    type="number"
                    inputMode="numeric"
                    min={table.minBet}
                    max={walletBalance ?? undefined}
                    value={buyInValue}
                    onChange={(e) => setBuyInState({ key: tableId, value: e.target.value })}
                    className="tabular w-28 rounded-md border border-border bg-surface-raised px-3 py-2 text-sm"
                  />
                  <button
                    type="button"
                    disabled={joinBusy || walletBalance === null || walletBalance < table.minBet}
                    onClick={joinTable}
                    className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
                  >
                    {joinBusy ? 'Joining…' : 'Take a seat'}
                  </button>
                </div>
                <p className="mt-2 text-xs text-text-muted">
                  Buy-in moves chips from your wallet to your seat (min {table.minBet.toLocaleString()}
                  {walletBalance !== null ? ` · wallet ${walletBalance.toLocaleString()}` : ''}). Leaving
                  returns the whole seat balance.
                </p>
              </div>
            ) : canBet ? (
              <div className="mt-3 flex flex-col gap-2">
                <label htmlFor="bet-amount" className="text-sm font-medium">
                  Your bet · {table.minBet.toLocaleString()}–{Math.min(table.maxBet, mySeat.chipBalance).toLocaleString()}
                </label>
                <input
                  id="bet-amount"
                  type="range"
                  min={table.minBet}
                  max={Math.max(table.minBet, maxAffordableBet)}
                  value={Number.parseInt(betValue, 10) || table.minBet}
                  onChange={(e) => setBetValue(e.target.value)}
                  disabled={maxAffordableBet < table.minBet}
                  className="w-full accent-primary"
                />
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={table.minBet}
                    max={maxAffordableBet}
                    value={betValue}
                    onChange={(e) => setBetValue(e.target.value)}
                    aria-label="Bet amount"
                    className="tabular w-28 rounded-md border border-border bg-surface-raised px-3 py-2 text-sm"
                  />
                  <button
                    type="button"
                    disabled={betBusy || maxAffordableBet < table.minBet}
                    onClick={submitBet}
                    className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
                  >
                    {betBusy ? 'Betting…' : `Bet ${(Number.parseInt(betValue, 10) || table.minBet).toLocaleString()}`}
                  </button>
                </div>
                <p className="text-xs text-text-muted">
                  {hand?.phase === 'BETTING'
                    ? `Betting closes in ${bettingRemaining !== null ? formatCountdown(bettingRemaining) : '—'} — the first bet opens the hand and picks the dealer.`
                    : 'Place the first bet to open a hand.'}
                  {maxAffordableBet < table.minBet
                    ? ' Your seat is below the minimum bet — top up below or leave and rejoin.'
                    : ''}
                </p>
                {canDeal && (
                  <button
                    type="button"
                    disabled={dealing}
                    onClick={dealHand}
                    className="self-start rounded-md border border-border bg-surface-raised px-4 py-2 text-sm font-medium transition-colors hover:bg-surface disabled:opacity-50"
                  >
                    {dealing ? 'Dealing…' : 'Deal the hand now'}
                  </button>
                )}
              </div>
            ) : isMyTurn ? (
              <div className="mt-3 flex flex-col gap-2">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={actionPending}
                    onClick={() => submitAction('hit')}
                    className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
                  >
                    Hit
                  </button>
                  <button
                    type="button"
                    disabled={actionPending}
                    onClick={() => submitAction('stand')}
                    className="rounded-md border border-border bg-surface-raised px-4 py-2 text-sm font-medium transition-colors hover:bg-surface disabled:opacity-50"
                  >
                    Stand
                  </button>
                </div>
                <p className="text-xs text-text-muted">
                  {myPlayer !== null && myPlayer.value !== null ? `You hold ${myPlayer.value}. ` : ''}
                  Dealer draws below 16 and stands on 16+. Timer {BLACKJACK_BETTING_TIMEOUT_MS / 1000}s
                  per turn; running out auto-stands.
                </p>
              </div>
            ) : hand !== null && hand.phase === 'BETTING' ? (
              <div className="mt-3">
                <p className="text-sm text-text-muted">
                  {myPlayer
                    ? `You bet ${myPlayer.bet.toLocaleString()} — waiting for the hand to be dealt.`
                    : hand.dealerUserId === myId
                      ? 'You deal this hand — wait for the bets, then deal.'
                      : 'Betting is open — the dealer cannot bet in their own hand.'}
                </p>
                {canDeal && (
                  <button
                    type="button"
                    disabled={dealing}
                    onClick={dealHand}
                    className="mt-3 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
                  >
                    {dealing ? 'Dealing…' : 'Deal the hand'}
                  </button>
                )}
              </div>
            ) : hand !== null && hand.phase === 'SETTLED' ? (
              <div className="mt-3">
                <p className="text-sm text-text-muted">
                  {myPlayer
                    ? myPlayer.result !== null
                      ? `${blackjackOutcomeLabel(myPlayer.result)} — ${myPlayer.payout !== null ? `net ${myPlayer.payout - myPlayer.bet >= 0 ? '+' : ''}${(myPlayer.payout - myPlayer.bet).toLocaleString()}` : ''}`
                      : 'Hand settled.'
                    : 'Hand settled — place a bet to join the next one.'}
                </p>
                {canDeal && (
                  <button
                    type="button"
                    disabled={dealing}
                    onClick={dealHand}
                    className="mt-3 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
                  >
                    {dealing ? 'Dealing…' : 'Deal next hand'}
                  </button>
                )}
              </div>
            ) : hand !== null && hand.phase === 'DEALER_PLAY' ? (
              <p className="mt-3 text-sm text-text-muted">Dealer plays — the hand settles in a moment.</p>
            ) : (
              <p className="mt-3 text-sm text-text-muted">
                {hand !== null && hand.currentPlayerUserId !== null
                  ? `${nameOf(hand.currentPlayerUserId)} to act.`
                  : 'Waiting for the next hand…'}
              </p>
            )}
            {actionError !== null && <p className="mt-2 text-sm text-danger">{actionError}</p>}
            {mySeat !== null && (
              <div className="mt-4 border-t border-border pt-3">
                <p className="text-sm font-medium">Top up your seat</p>
                <div className="mt-2 flex items-center gap-2">
                  <label className="sr-only" htmlFor="top-up-amount">
                    Top-up amount
                  </label>
                  <input
                    id="top-up-amount"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={walletBalance ?? undefined}
                    value={topUpValue}
                    onChange={(e) => setTopUpState({ key: tableId, value: e.target.value })}
                    className="tabular w-28 rounded-md border border-border bg-surface-raised px-3 py-2 text-sm"
                  />
                  <button
                    type="button"
                    disabled={topUpBusy || walletBalance === null || walletBalance <= 0}
                    onClick={topUp}
                    className="rounded-md border border-border bg-surface-raised px-3 py-2 text-sm font-medium transition-colors hover:bg-surface disabled:opacity-50"
                  >
                    {topUpBusy ? 'Topping up…' : 'Top up'}
                  </button>
                </div>
                <p className="mt-1 text-xs text-text-muted">
                  Moves chips from your wallet to your seat.
                </p>
              </div>
            )}
          </section>

          <section className="rounded-lg border border-border bg-surface p-4" aria-label="Table activity">
            <h2 className="mb-2 text-base font-semibold">Table activity</h2>
            {feed.length === 0 ? (
              <p className="text-sm text-text-muted">Bets, actions and results show up here.</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {feed.map((entry) => (
                  <li key={entry.key} className="flex gap-2 text-sm">
                    <span className="tabular shrink-0 text-xs text-text-muted">{entry.time}</span>
                    <span>{entry.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* XB-08 — table chat (scope `blackjack`, same shape as poker chat). */}
          <section className="rounded-lg border border-border bg-surface p-4" aria-label="Table chat">
            <h2 className="mb-2 text-base font-semibold">Table chat</h2>
            {chat.length === 0 ? (
              <p className="text-sm text-text-muted">No messages yet — say hi to the table.</p>
            ) : (
              <ul className="flex max-h-64 flex-col gap-2 overflow-y-auto">
                {chat.map((message) => (
                  <li key={message.id} className="text-sm">
                    <span className="text-xs text-text-muted">
                      {new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      {' · '}
                    </span>
                    <span className="font-medium">{message.displayName}</span>
                    {mutedUsers.has(message.userId) && (
                      <span className="ml-1 rounded-full bg-warning/15 px-1.5 text-[10px] font-medium text-warning">
                        muted
                      </span>
                    )}
                    <span>: {message.text}</span>
                    {isAdmin && message.userId !== myId && (
                      <button
                        type="button"
                        onClick={() => toggleMute(message.userId)}
                        className="ml-2 rounded-md border border-border bg-surface-raised px-2 py-0.5 text-xs font-medium transition-colors hover:bg-surface"
                      >
                        {mutedUsers.has(message.userId) ? 'Unmute' : 'Mute'}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {amMuted && (
              <p className="mt-2 text-sm text-warning">You are muted in this chat — an admin can unmute you.</p>
            )}
            <div className="mt-3 flex items-center gap-2">
              <label className="sr-only" htmlFor="blackjack-chat-input">
                Message the table
              </label>
              <input
                id="blackjack-chat-input"
                type="text"
                value={chatDraft}
                maxLength={CHAT_MAX_LENGTH}
                disabled={amMuted}
                onChange={(e) => setChatDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') sendChat();
                }}
                placeholder={amMuted ? 'You are muted in this chat' : 'Message the table'}
                className="min-w-0 flex-1 rounded-md border border-border bg-surface-raised px-3 py-2 text-sm disabled:opacity-50"
              />
              <button
                type="button"
                onClick={sendChat}
                disabled={chatDraft.trim().length === 0 || chatSending || amMuted}
                className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
              >
                {chatSending ? 'Sending…' : 'Send'}
              </button>
            </div>
            {chatDraft.length > 0 && (
              <p className="mt-1 text-right text-xs text-text-muted">
                {chatDraft.length}/{CHAT_MAX_LENGTH}
              </p>
            )}
            {chatError !== null && <p className="mt-2 text-sm text-danger">{chatError}</p>}
          </section>

          {/* XB-08 — admin controls for this table. */}
          {isAdmin && (
            <section className="rounded-lg border border-border bg-surface p-4" aria-label="Admin controls">
              <h2 className="mb-2 text-base font-semibold">Admin controls</h2>
              <p className="text-sm text-text-muted">
                Close the table to cancel the open hand (bets refunded) and pay every seat back to its wallet.
                Kick removes one player — refused while they have a bet in the open hand or are dealing it.
              </p>
              <button
                type="button"
                disabled={adminBusy || table.status === 'CLOSED'}
                onClick={() => void closeTableAsAdmin()}
                className="mt-3 rounded-md border border-danger bg-danger/10 px-3 py-2 text-sm font-medium text-danger transition-colors hover:bg-danger/20 disabled:opacity-50"
              >
                {adminBusy ? 'Working…' : 'Close table'}
              </button>
              {table.seats.length > 0 && (
                <ul className="mt-3 flex flex-col gap-2">
                  {table.seats.map((seat) => (
                    <li key={seat.id} className="flex items-center justify-between gap-2 text-sm">
                      <span>
                        {nameOf(seat.userId)} · {seat.chipBalance.toLocaleString()} chips
                        {seat.userId === hand?.dealerUserId ? ' · Dealer' : ''}
                      </span>
                      {seat.userId !== myId && (
                        <button
                          type="button"
                          disabled={adminBusy || table.status === 'CLOSED'}
                          onClick={() => void kickPlayerAsAdmin(seat.userId)}
                          className="rounded-md border border-border bg-surface-raised px-2 py-1 text-xs font-medium transition-colors hover:bg-surface disabled:opacity-50"
                        >
                          Kick
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {adminError !== null && <p className="mt-2 text-sm text-danger">{adminError}</p>}
            </section>
          )}
        </aside>
      </div>

      {/* XB-06 — personal stats + settled-hand history for this table. */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-border bg-surface p-4" aria-label="Your stats at this table">
          <h2 className="mb-2 text-base font-semibold">Your stats at this table</h2>
          {stats === null ? (
            <p className="text-sm text-text-muted">Loading your stats…</p>
          ) : stats.handsPlayed === 0 && stats.handsDealt === 0 ? (
            <p className="text-sm text-text-muted">
              No settled hands yet — play a hand and your wins, losses and profit show up here.
            </p>
          ) : (
            <dl className="grid grid-cols-3 gap-2 text-sm">
              <div>
                <dt className="text-xs text-text-muted">Hands played</dt>
                <dd className="tabular font-semibold">{stats.handsPlayed}</dd>
              </div>
              <div>
                <dt className="text-xs text-text-muted">Wins / losses / pushes</dt>
                <dd className="tabular font-semibold">
                  {stats.wins} / {stats.losses} / {stats.pushes}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-text-muted">Total profit</dt>
                <dd className={`tabular font-semibold ${stats.totalProfit >= 0 ? 'text-success' : 'text-danger'}`}>
                  {stats.totalProfit >= 0 ? '+' : ''}
                  {stats.totalProfit.toLocaleString()}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-text-muted">Blackjack</dt>
                <dd className="tabular font-semibold">{stats.blackjackCount}</dd>
              </div>
              <div>
                <dt className="text-xs text-text-muted">Xì bàn</dt>
                <dd className="tabular font-semibold">{stats.xiBanCount}</dd>
              </div>
              <div>
                <dt className="text-xs text-text-muted">Ngũ linh</dt>
                <dd className="tabular font-semibold">{stats.fiveCardCount}</dd>
              </div>
              <div>
                <dt className="text-xs text-text-muted">Hands dealt</dt>
                <dd className="tabular font-semibold">{stats.handsDealt}</dd>
              </div>
              <div>
                <dt className="text-xs text-text-muted">Total bet</dt>
                <dd className="tabular font-semibold">{stats.totalBet.toLocaleString()}</dd>
              </div>
              <div>
                <dt className="text-xs text-text-muted">Total payout</dt>
                <dd className="tabular font-semibold">{stats.totalPayout.toLocaleString()}</dd>
              </div>
            </dl>
          )}
        </section>

        <section className="rounded-lg border border-border bg-surface p-4" aria-label="Hand history">
          <h2 className="mb-2 text-base font-semibold">Hand history</h2>
          {history === null ? (
            <p className="text-sm text-text-muted">Loading history…</p>
          ) : history.hands.length === 0 ? (
            <p className="text-sm text-text-muted">No settled hands yet — finished hands show up here.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {history.hands.map((entry) => {
                const expanded = expandedHandId === entry.id;
                return (
                  <li key={entry.id} className="rounded-md border border-border bg-surface-raised p-3">
                    <button
                      type="button"
                      onClick={() => void toggleHandDetail(entry.id)}
                      className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
                      aria-expanded={expanded}
                    >
                      <span className="text-sm font-medium">
                        Hand {entry.handNumber} · Dealer {entry.dealer ? displayName(entry.dealer) : nameOf(entry.dealerUserId)}
                        {entry.dealerValue > 0 ? ` · ${entry.dealerValue}` : ''}
                      </span>
                      <span className="text-xs text-text-muted">
                        {entry.completedAt !== null
                          ? new Date(entry.completedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                          : ''}
                        {' · '}
                        {expanded ? 'Hide replay' : 'Replay'}
                      </span>
                    </button>
                    <p className="mt-1 text-sm text-text-muted">
                      {entry.players
                        .map(
                          (player) =>
                            `${player.user ? displayName(player.user) : nameOf(player.userId)} ${player.net >= 0 ? '+' : ''}${player.net.toLocaleString()}${player.result !== null ? ` (${blackjackOutcomeLabel(player.result)})` : ''}`,
                        )
                        .join(', ')}
                    </p>
                    {expanded && (
                      <div className="mt-3 border-t border-border pt-3">
                        {detailBusy || handDetail === null ? (
                          <p className="text-sm text-text-muted">Loading replay…</p>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-center gap-3">
                              <span className="text-xs text-text-muted">
                                Dealer {handDetail.dealer ? displayName(handDetail.dealer) : nameOf(handDetail.dealerUserId)} · {handDetail.dealerValue}
                              </span>
                              <span className="flex gap-1">
                                {handDetail.dealerCards.map((card, i) => (
                                  <CardView key={`history-dealer-${i}`} card={card} />
                                ))}
                              </span>
                            </div>
                            {handDetail.players.map((player) => (
                              <div key={player.userId} className="mt-2 flex flex-wrap items-center gap-3">
                                <span className="text-xs text-text-muted">
                                  {player.user ? displayName(player.user) : nameOf(player.userId)} · bet{' '}
                                  {player.bet.toLocaleString()} ·{' '}
                                  {player.result !== null ? blackjackOutcomeLabel(player.result) : '—'} ·{' '}
                                  {player.net >= 0 ? '+' : ''}
                                  {player.net.toLocaleString()}
                                </span>
                                <span className="flex gap-1">
                                  {player.cards.map((card, i) => (
                                    <CardView key={`history-${player.userId}-${i}`} card={card} />
                                  ))}
                                </span>
                              </div>
                            ))}
                            <ul className="mt-3 flex flex-col gap-1">
                              {handDetail.actions.map((action) => (
                                <li key={action.sequence} className="text-xs text-text-muted">
                                  #{action.sequence} {action.user ? displayName(action.user) : nameOf(action.userId)} ·{' '}
                                  {action.actionType}
                                  {blackjackActionAmountText(action.actionType, action.amount)}
                                </li>
                              ))}
                            </ul>
                          </>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {history !== null && history.total > history.hands.length && (
            <p className="mt-2 text-xs text-text-muted">
              Showing the latest {history.hands.length} of {history.total} settled hands.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
