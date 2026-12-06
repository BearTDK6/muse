'use client';

import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  appendChatMessage,
  deriveActionPanel,
  displayName,
  formatCard,
  isRedSuit,
  phaseLabel,
  replaceChatHistory,
  seatPosition,
  turnRemainingMs,
  TURN_TIMEOUT_MS,
  type Card,
  type ChatMessage,
  type GameStateSnapshot,
  type PrivateHandView,
  type PublicHandView,
  type PublicTableView,
} from '@/lib/poker-table';

/**
 * WS-04 — poker table UI (PRD §5.3 Screen 4, docs/api-contract.md §2).
 *
 * A live game room: seats around the table, hole/community cards, pot,
 * blinds, dealer button, a 20s turn timer and the action panel
 * (Fold / Check / Call / Bet / Raise / All-in). The socket is the same
 * gateway WS-01/WS-02/WS-03 built: JWT auth on connect, `game:state`
 * snapshots, `game:action_updated` broadcasts, `game:reconnect` after a
 * dropped socket. The server stays authoritative — the panel only offers
 * what the public hand view allows, and every action is re-validated
 * through the engine (a rejection surfaces the server's error code).
 *
 * Layout keeps the table clear: chat (CHAT-01) lives as a docked panel
 * in the side column, never over the felt.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const TOKEN_KEY = 'cpc_token';

interface PublicProfile {
  id: string;
  fullName: string;
  nickname: string | null;
  avatarUrl: string | null;
  department: string | null;
  role: string;
  createdAt: string;
}

interface TournamentInfo {
  id: string;
  name: string;
  description: string | null;
  status: string;
  maxPlayers: number;
  startingChips: number;
  smallBlind: number;
  bigBlind: number;
  blindInterval: number;
  startsAt: string | null;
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

type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'error';

interface AckResponse {
  ok: boolean;
  error?: string;
  message?: string;
  reconnected?: boolean;
  graceRemainingMs?: number;
}

function isAck(value: unknown): value is AckResponse {
  return typeof value === 'object' && value !== null && 'ok' in value;
}

function formatCountdown(ms: number): string {
  return `${Math.ceil(ms / 1000)}s`;
}

/** Merge a public hand view into the snapshot, keeping our hole cards. */
function mergePublicHand(
  prev: GameStateSnapshot | null,
  hand: PublicHandView,
): PrivateHandView {
  const sameHand = prev?.hand?.handNumber === hand.handNumber;
  return { ...hand, holeCards: sameHand ? (prev?.hand?.holeCards ?? null) : null };
}

function CardView({ card, large }: Readonly<{ card: Card; large?: boolean }>) {
  return (
    <span
      className={`inline-flex items-center justify-center rounded-md border bg-white font-semibold text-black shadow-sm ${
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

export default function PokerTable({ tableId }: Readonly<{ tableId: string }>) {
  const [hasToken, setHasToken] = useState<boolean | null>(null);
  const [me, setMe] = useState<PublicProfile | null>(null);
  const [tournament, setTournament] = useState<TournamentInfo | null>(null);
  const [profiles, setProfiles] = useState<Map<string, PublicProfile>>(new Map());
  const [snapshot, setSnapshot] = useState<GameStateSnapshot | null>(null);
  const [connection, setConnection] = useState<ConnectionStatus>('connecting');
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [turnAnchorMs, setTurnAnchorMs] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [disconnected, setDisconnected] = useState<Map<string, DisconnectInfo>>(new Map());
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [amountState, setAmountState] = useState({ turnKey: 'no-hand', value: '' });
  const [startingHand, setStartingHand] = useState(false);
  const [leftTable, setLeftTable] = useState(false);
  // CHAT-01 — table chat + tournament chat (tabs in the side column).
  const [tableChat, setTableChat] = useState<ChatMessage[]>([]);
  const [tournamentChat, setTournamentChat] = useState<ChatMessage[]>([]);
  const [chatTab, setChatTab] = useState<'table' | 'tournament'>('table');
  const [chatDraft, setChatDraft] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatSending, setChatSending] = useState(false);
  // CHAT-02 — user ids muted in each room (from `chat:muted` events,
  // or from a `muted` send rejection for the current user).
  const [mutedTableUsers, setMutedTableUsers] = useState<ReadonlySet<string>>(new Set());
  const [mutedTournamentUsers, setMutedTournamentUsers] = useState<ReadonlySet<string>>(new Set());

  const socketRef = useRef<Socket | null>(null);
  const joinedRef = useRef(false);
  const feedKeyRef = useRef(0);
  const actionTimeoutRef = useRef<number | null>(null);
  const chatTimeoutRef = useRef<number | null>(null);

  const hand = snapshot?.hand ?? null;
  const table: PublicTableView | null = snapshot?.table ?? null;
  const myId = me?.id ?? null;

  // Ref mirrors so socket callbacks (subscribed once) always see fresh
  // names instead of the first render's empty profiles.
  const profilesRef = useRef<Map<string, PublicProfile>>(new Map());
  profilesRef.current = profiles;
  const myIdRef = useRef<string | null>(null);
  myIdRef.current = myId;
  const tableRef = useRef<PublicTableView | null>(null);
  tableRef.current = table;
  // LB-01b — the table this client is actually playing at: a merge can
  // move the player to another table mid-tournament, and the server
  // then sends a fresh `game:state` snapshot for the new table. Every
  // emit below uses this ref (not the `tableId` prop) so actions keep
  // going to the right table after a move.
  const currentTableIdRef = useRef(tableId);
  const panel = deriveActionPanel(hand, myId);
  const isAdmin = me?.role === 'ADMIN';
  const mySeat = table?.seats.find((s) => s.userId === myId) ?? null;
  const isSpectator = mySeat === null && isAdmin;
  const handLive = hand !== null && hand.phase !== 'hand-completed' && hand.phase !== 'waiting';
  const canStartHand = isAdmin && (!handLive || hand?.phase === 'hand-completed');
  const turnRemaining = hand !== null && hand.toActPlayerId !== null && handLive
    ? turnRemainingMs(turnAnchorMs, clockOffsetMs)
    : null;
  const turnKey = hand === null ? 'no-hand' : `${hand.handNumber}:${hand.toActPlayerId ?? 'none'}:${hand.phase}`;

  function pushFeed(text: string) {
    feedKeyRef.current += 1;
    const entry: FeedEntry = {
      key: feedKeyRef.current,
      text,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    };
    setFeed((prev) => [entry, ...prev].slice(0, 10));
  }

  // The bet/raise amount resets whenever the turn changes: a bet opens
  // at the big blind, a raise defaults to current bet + one big blind.
  // Adjusted during render (the documented "adjusting state when a prop
  // changes" pattern) — an effect setState here would trip the React
  // Compiler's set-state-in-effect rule.
  const defaultAmount = panel.canBet
    ? String(panel.minBet)
    : panel.canRaise
      ? String(panel.defaultRaiseTo)
      : '';
  if (amountState.turnKey !== turnKey) {
    setAmountState({ turnKey, value: defaultAmount });
  }
  const amount = amountState.turnKey === turnKey ? amountState.value : defaultAmount;
  function setAmount(value: string) {
    setAmountState({ turnKey, value });
  }

  // Tick the turn timer and the grace countdowns.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);

  // Socket lifecycle: connect with the JWT, join the table, and resume
  // with `game:reconnect` when the socket drops and comes back (WS-03).
  // All state updates happen inside socket callbacks, never
  // synchronously in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) {
      Promise.resolve().then(() => setHasToken(false));
      return;
    }
    Promise.resolve().then(() => setHasToken(true));

    const socket = io(API_URL, { auth: { token } });
    socketRef.current = socket;

    function applySnapshot(next: GameStateSnapshot) {
      setClockOffsetMs(Date.parse(next.serverTime) - Date.now());
      setTurnAnchorMs(Date.parse(next.serverTime));
      // LB-01b — a snapshot for another table means a merge moved us:
      // follow it so every later emit targets the new table.
      currentTableIdRef.current = next.table.id;
      setSnapshot(next);
    }

    socket.on('connect', () => {
      setConnection('connected');
      setConnectionError(null);
      const payload = { tableId: currentTableIdRef.current };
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
          setJoinError(res.message ?? res.error ?? 'Could not join the table');
        }
      };
      if (joinedRef.current) {
        socket.emit('game:reconnect', payload, ack);
      } else {
        socket.emit('game:join_table', payload, ack);
      }
    });

    socket.on('disconnect', () => {
      setConnection('reconnecting');
    });

    socket.on('connect_error', (err: Error) => {
      setConnection('error');
      setConnectionError(err.message === 'unauthorized' ? 'Sign-in expired — sign in again and reload.' : err.message);
    });

    socket.on('game:state', (payload: unknown) => {
      const snap = payload as GameStateSnapshot;
      if (!snap || typeof snap !== 'object' || !('table' in snap)) return;
      applySnapshot(snap);
    });

    socket.on('game:hand_started', (payload: unknown) => {
      const data = payload as { handNumber: number; hand: PublicHandView; serverTime: string };
      if (!data || typeof data !== 'object') return;
      setClockOffsetMs(Date.parse(data.serverTime) - Date.now());
      setTurnAnchorMs(Date.parse(data.serverTime));
      setSnapshot((prev) => {
        if (prev === null) return prev;
        if (prev.hand?.handNumber === data.handNumber) return prev;
        return { ...prev, hand: { ...data.hand, holeCards: null }, serverTime: data.serverTime };
      });
      pushFeed(`Hand ${data.handNumber} started`);
    });

    socket.on('game:action_updated', (payload: unknown) => {
      const data = payload as {
        handNumber: number;
        action: { playerId: string; type: string; amount?: number };
        hand: PublicHandView;
        serverTime: string;
        timeout?: boolean;
      };
      if (!data || typeof data !== 'object') return;
      setClockOffsetMs(Date.parse(data.serverTime) - Date.now());
      setTurnAnchorMs(Date.parse(data.serverTime));
      setSnapshot((prev) => {
        if (prev === null) return prev;
        return { ...prev, hand: mergePublicHand(prev, data.hand), serverTime: data.serverTime };
      });
      const actor = data.action.playerId;
      const label = data.timeout ? `${data.action.type} (auto-play — time expired)` : data.action.type;
      const amountText = data.action.amount !== undefined ? ` ${data.action.amount.toLocaleString()}` : '';
      pushFeed(`${nameOf(actor)}: ${label}${amountText}`);
    });

    socket.on('game:hand_completed', (payload: unknown) => {
      const data = payload as {
        handNumber: number;
        hand: PublicHandView;
        winnerId: string | null;
        payouts: Array<{ playerId: string; amount: number }>;
        serverTime: string;
      };
      if (!data || typeof data !== 'object') return;
      setSnapshot((prev) => {
        if (prev === null) return prev;
        return { ...prev, hand: mergePublicHand(prev, data.hand), serverTime: data.serverTime };
      });
      // The banner itself is derived from the hand view during render
      // (it also covers a player who joins after the hand completed);
      // the feed just notes the result. At a showdown `winnerId` is
      // null and every payout recipient is a winner.
      const winners = data.winnerId !== null
        ? [{ playerId: data.winnerId, amount: data.payouts.find((p) => p.playerId === data.winnerId)?.amount ?? 0 }]
        : data.payouts;
      if (winners.length > 0) {
        pushFeed(
          `Hand ${data.handNumber} completed — ${winners.map((w) => `${nameOf(w.playerId)} +${w.amount.toLocaleString()}`).join(', ')}`,
        );
      }
    });

    socket.on('game:player_disconnected', (payload: unknown) => {
      const data = payload as { userId: string; graceEndsAt: string };
      if (!data || typeof data !== 'object') return;
      setDisconnected((prev) => new Map(prev).set(data.userId, { userId: data.userId, graceEndsAt: data.graceEndsAt }));
      pushFeed(`${nameOf(data.userId)} disconnected — 60s grace to reconnect`);
    });

    socket.on('game:player_reconnected', (payload: unknown) => {
      const data = payload as { userId: string };
      if (!data || typeof data !== 'object') return;
      setDisconnected((prev) => {
        const next = new Map(prev);
        next.delete(data.userId);
        return next;
      });
      pushFeed(`${nameOf(data.userId)} reconnected`);
    });

    // LB-01b — the tables merged: the snapshot that follows (or
    // already arrived) carries the new seating; the feed just notes it.
    socket.on('game:table_balanced', (payload: unknown) => {
      const data = payload as { tables?: unknown[]; closedTableIds?: unknown[] };
      if (!data || typeof data !== 'object') return;
      const count = Array.isArray(data.tables) ? data.tables.length : 0;
      pushFeed(
        `Tables balanced — ${count} table${count === 1 ? '' : 's'} now${
          Array.isArray(data.closedTableIds) && data.closedTableIds.length > 0 ? ` (${data.closedTableIds.length} closed)` : ''
        }`,
      );
    });

    socket.on('gateway:error', (payload: unknown) => {
      const data = payload as { error?: string; message?: string };
      pushFeed(`Error: ${data?.message ?? data?.error ?? 'unknown error'}`);
    });

    // CHAT-01 — history on join replaces the list for that scope; a new
    // message appends (deduped by id — the sender gets both the ack and
    // the broadcast).
    socket.on('chat:history', (payload: unknown) => {
      const data = payload as { scope: string; scopeId: string; messages: ChatMessage[] };
      if (!data || typeof data !== 'object' || !Array.isArray(data.messages)) return;
      if (data.scope === 'table') setTableChat(replaceChatHistory(data.messages));
      else if (data.scope === 'tournament') setTournamentChat(replaceChatHistory(data.messages));
    });

    socket.on('chat:new_message', (payload: unknown) => {
      const message = payload as ChatMessage;
      if (!message || typeof message !== 'object' || typeof message.id !== 'string') return;
      if (message.scope === 'table') setTableChat((prev) => appendChatMessage(prev, message));
      else if (message.scope === 'tournament') {
        setTournamentChat((prev) => appendChatMessage(prev, message));
      }
    });

    // CHAT-02 — mute state for a room: keep the per-scope muted sets
    // in sync so admins see Mute/Unmute correctly and a muted player
    // sees the input disabled.
    socket.on('chat:muted', (payload: unknown) => {
      const data = payload as {
        scope: string;
        userId: string;
        muted: boolean;
        mutedUntil: string | null;
      };
      if (!data || typeof data !== 'object' || typeof data.userId !== 'string') return;
      const apply = (prev: ReadonlySet<string>) => {
        const next = new Set(prev);
        if (data.muted) next.add(data.userId);
        else next.delete(data.userId);
        return next;
      };
      if (data.scope === 'table') setMutedTableUsers(apply);
      else if (data.scope === 'tournament') setMutedTournamentUsers(apply);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
      joinedRef.current = false;
    };
    // `nameOf` reads names through ref mirrors (see above), so the
    // socket stays subscribed while profiles load — re-subscribing on
    // every profile change would drop the live game.
  }, [tableId]);

  // The caller's identity (id + role for the admin start button).
  useEffect(() => {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) return;
    fetch(`${API_URL}/api/users/me`, { headers: { authorization: `Bearer ${token}` } })
      .then((res) => {
        if (!res.ok) return;
        return res.json() as Promise<PublicProfile>;
      })
      .then((user) => {
        if (user) setMe(user);
      })
      .catch(() => undefined);
  }, []);

  // Tournament name + seat display names, once the snapshot tells us
  // which tournament this table belongs to.
  useEffect(() => {
    const tournamentId = snapshot?.table.tournamentId;
    if (!tournamentId) return;
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) return;
    const headers = { authorization: `Bearer ${token}` };
    fetch(`${API_URL}/api/tournaments/${tournamentId}`, { headers })
      .then((res) => (res.ok ? (res.json() as Promise<TournamentInfo>) : null))
      .then((info) => {
        if (info) setTournament(info);
      })
      .catch(() => undefined);
    fetch(`${API_URL}/api/tournaments/${tournamentId}/tables`, { headers })
      .then((res) => (res.ok ? (res.json() as Promise<{ tables: Array<{ id: string; seats: Array<TableSeatLike> }> }>) : null))
      .then((body) => {
        if (!body) return;
        // LB-01b — look up the table the snapshot says we are at, not
        // the prop: a merge may have moved us since the page loaded.
        const mine = body.tables.find((t) => t.id === (snapshot?.table.id ?? tableId));
        if (!mine) return;
        const next = new Map<string, PublicProfile>();
        for (const seat of mine.seats) {
          if (seat.user) next.set(seat.userId, seat.user);
        }
        setProfiles(next);
      })
      .catch(() => undefined);
  }, [snapshot?.table.tournamentId, snapshot?.table.id, tableId]);

  function nameOf(userId: string): string {
    if (userId === myIdRef.current) return 'You';
    const profile = profilesRef.current.get(userId);
    return profile
      ? displayName(profile)
      : `Seat ${tableRef.current?.seats.find((s) => s.userId === userId)?.seatNumber ?? '?'}`;
  }

  function submitAction(action: string, amountValue?: number) {
    const socket = socketRef.current;
    if (!socket || !hand || actionPending) return;
    setActionError(null);
    setActionPending(true);
    if (actionTimeoutRef.current !== null) window.clearTimeout(actionTimeoutRef.current);
    actionTimeoutRef.current = window.setTimeout(() => {
      setActionPending(false);
      setActionError('No response from the server — try again.');
    }, 5000);
    const payload: Record<string, unknown> = {
      tableId: currentTableIdRef.current,
      action,
      idempotencyKey: crypto.randomUUID(),
      handId: String(hand.handNumber),
    };
    if (amountValue !== undefined) payload.amount = amountValue;
    socket.emit('game:action', payload, (res: unknown) => {
      if (actionTimeoutRef.current !== null) {
        window.clearTimeout(actionTimeoutRef.current);
        actionTimeoutRef.current = null;
      }
      setActionPending(false);
      if (isAck(res) && !res.ok) {
        setActionError(res.message ?? res.error ?? 'Action rejected');
      }
    });
  }

  function startHand() {
    const socket = socketRef.current;
    if (!socket || startingHand) return;
    setActionError(null);
    setStartingHand(true);
    socket.emit('game:start_hand', { tableId: currentTableIdRef.current }, (res: unknown) => {
      setStartingHand(false);
      if (isAck(res) && !res.ok) {
        setActionError(res.message ?? res.error ?? 'Could not start the hand');
      }
    });
  }

  function leaveTable() {
    const socket = socketRef.current;
    if (socket) {
      socket.emit('game:leave_table', { tableId: currentTableIdRef.current });
      socket.disconnect();
    }
    setLeftTable(true);
  }

  // CHAT-01 — send the draft to the open tab's room: the table room for
  // "Table", the whole tournament for "Tournament". The server trims the
  // text, snapshots the sender's name + avatar, and broadcasts it back
  // (the ack only confirms it was stored).
  //
  // CHAT-02 — a `muted` rejection marks the current user muted in that
  // room (so the input disables); `rate_limited` / `message_too_long`
  // surface the server's message, which carries the retry time.
  function sendChat() {
    const socket = socketRef.current;
    const text = chatDraft.trim();
    const scopeId = chatTab === 'table' ? currentTableIdRef.current : snapshot?.table.tournamentId;
    if (!socket || text.length === 0 || !scopeId || chatSending) return;
    setChatError(null);
    setChatSending(true);
    if (chatTimeoutRef.current !== null) window.clearTimeout(chatTimeoutRef.current);
    chatTimeoutRef.current = window.setTimeout(() => {
      setChatSending(false);
      setChatError('No response from the server — try again.');
    }, 5000);
    socket.emit('chat:send', { scope: chatTab, scopeId, text }, (res: unknown) => {
      if (chatTimeoutRef.current !== null) {
        window.clearTimeout(chatTimeoutRef.current);
        chatTimeoutRef.current = null;
      }
      setChatSending(false);
      if (isAck(res) && !res.ok) {
        if (res.error === 'muted' && myId) {
          const addSelf = (prev: ReadonlySet<string>) => new Set(prev).add(myId);
          if (chatTab === 'table') setMutedTableUsers(addSelf);
          else setMutedTournamentUsers(addSelf);
        }
        setChatError(res.message ?? res.error ?? 'Could not send the message');
      } else {
        setChatDraft('');
      }
    });
  }

  // CHAT-02 — admin mute/unmute for one sender in the open tab's room.
  // The server broadcasts `chat:muted`, which updates the muted sets.
  function toggleMute(userId: string) {
    const socket = socketRef.current;
    const scopeId = chatTab === 'table' ? currentTableIdRef.current : snapshot?.table.tournamentId;
    if (!socket || !scopeId) return;
    const mutedSet = chatTab === 'table' ? mutedTableUsers : mutedTournamentUsers;
    socket.emit(
      'chat:mute',
      { scope: chatTab, scopeId, userId, muted: !mutedSet.has(userId) },
      (res: unknown) => {
        if (isAck(res) && !res.ok) {
          setChatError(res.message ?? res.error ?? 'Could not change the mute');
        }
      },
    );
  }

  if (hasToken === null) {
    return <p className="text-sm text-text-muted">Loading the game room…</p>;
  }

  if (!hasToken) {
    return (
      <div className="rounded-lg border border-border bg-surface p-5">
        <h2 className="mb-2 text-base font-semibold">Sign in to play</h2>
        <p className="text-sm text-text-muted">
          The game room needs you to be signed in.{' '}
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
        <p className="text-sm text-text-muted">Your seat and chips are kept — rejoin any time from the tournament page.</p>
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
  // CHAT-01 — the messages of the open tab.
  const chatMessages = chatTab === 'table' ? tableChat : tournamentChat;
  // CHAT-02 — a muted player sees the input disabled in that room
  // (`isAdmin` is defined above, next to `canStartHand`).
  const mutedInOpenTab = chatTab === 'table' ? mutedTableUsers : mutedTournamentUsers;
  const amMuted = myId !== null && mutedInOpenTab.has(myId);
  const CHAT_MAX_LENGTH = 500;
  if (mySeat !== null) {
    const myIndex = orderedSeats.findIndex((s) => s.userId === myId);
    if (myIndex > 0) {
      const rotated = [...orderedSeats.slice(myIndex), ...orderedSeats.slice(0, myIndex)];
      orderedSeats.splice(0, orderedSeats.length, ...rotated);
    }
  }
  const showdownCards = new Map<string, [Card, Card]>();
  if (hand?.showdown) {
    for (const result of hand.showdown.results) {
      showdownCards.set(result.playerId, result.holeCards);
    }
  }
  // Completion banner, derived from the hand view itself: at a showdown
  // `winnerId` is null and every payout recipient is a winner; deriving
  // it here (instead of only from the `game:hand_completed` event) also
  // shows it to a player who joins after the hand completed.
  const completedWinners: Array<{ playerId: string; amount: number }> =
    hand !== null && hand.phase === 'hand-completed'
      ? hand.winnerId !== null
        ? [{ playerId: hand.winnerId, amount: hand.payouts.find((p) => p.playerId === hand.winnerId)?.amount ?? 0 }]
        : hand.payouts
      : [];

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {tournament?.name ?? 'Game room'} · Table {table.tableNumber}
          </h1>
          <p className="mt-1 text-sm text-text-muted">
            {tournament ? `${tournament.status} · ` : ''}
            Blinds {hand ? `${hand.smallBlind}/${hand.bigBlind}` : tournament ? `${tournament.smallBlind}/${tournament.bigBlind}` : '—'}
            {hand ? ` · Hand ${hand.handNumber} · ${phaseLabel(hand.phase)}` : ' · No hand yet'}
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
          <button
            type="button"
            onClick={leaveTable}
            className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium transition-colors hover:bg-surface"
          >
            Leave table
          </button>
        </div>
      </div>

      {hand !== null && hand.phase === 'hand-completed' && completedWinners.length > 0 && (
        <div className="rounded-lg border border-success/40 bg-success/10 p-4" role="status">
          <p className="text-sm font-semibold">
            {completedWinners.length === 1
              ? `${nameOf(completedWinners[0]!.playerId)} wins ${completedWinners[0]!.amount.toLocaleString()} chips`
              : `Showdown — ${completedWinners.map((w) => `${nameOf(w.playerId)} +${w.amount.toLocaleString()}`).join(', ')}`}
          </p>
          <p className="mt-1 text-xs text-text-muted">
            Hand {hand.handNumber} completed
            {hand.eliminatedPlayerIds.length > 0
              ? ` · eliminated: ${hand.eliminatedPlayerIds.map((id) => nameOf(id)).join(', ')}`
              : ''}
          </p>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        {/* The table itself — pot and timer stay in the centre. */}
        <section aria-label="Poker table" className="relative min-h-[430px] overflow-hidden rounded-2xl border border-border bg-surface-raised p-4">
          {/* Felt */}
          <div className="pointer-events-none absolute inset-6 rounded-[45%] border border-border bg-surface" />
          {/* Community cards + pot, always visible in the centre. */}
          <div className="absolute left-1/2 top-1/2 z-10 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-2">
            <div className="flex items-center gap-1.5" aria-label="Community cards">
              {[0, 1, 2, 3, 4].map((i) =>
                hand && hand.board[i] ? (
                  <CardView key={`${hand.handNumber}-${i}`} card={hand.board[i]!} />
                ) : (
                  <span
                    key={`empty-${i}`}
                    className="inline-flex h-12 w-9 items-center justify-center rounded-md border border-dashed border-border bg-surface/60"
                  />
                ),
              )}
            </div>
            <p className="text-center">
              <span className="block text-[11px] uppercase tracking-wide text-text-muted">Pot</span>
              <span className="tabular text-2xl font-bold">{(hand?.pot ?? 0).toLocaleString()}</span>
            </p>
            {hand !== null && hand.pots.length > 1 && (
              <p className="text-xs text-text-muted">
                {hand.pots.map((p) => p.amount.toLocaleString()).join(' + ')} across {hand.pots.length} pots
              </p>
            )}
            {turnRemaining !== null && hand !== null && hand.toActPlayerId !== null && (
              <p
                className={`tabular rounded-full px-3 py-1 text-sm font-semibold ${
                  turnRemaining <= 5000 ? 'bg-danger/20 text-danger' : 'bg-warning/15 text-warning'
                }`}
                role="timer"
                aria-label={`Turn timer: ${formatCountdown(turnRemaining)} remaining`}
              >
                {hand.toActPlayerId === myId ? 'Your turn · ' : `${nameOf(hand.toActPlayerId)} · `}
                {turnRemaining <= 0 ? 'time up — auto-play pending' : formatCountdown(turnRemaining)}
              </p>
            )}
            {hand !== null && hand.toActPlayerId === null && handLive && (
              <p className="text-xs text-text-muted">Dealing…</p>
            )}
          </div>

          {/* Seats around the felt. */}
          {orderedSeats.map((seat, index) => {
            const pos = seatPosition(index, orderedSeats.length);
            const profile = profiles.get(seat.userId);
            const handPlayer = hand?.players.find((p) => p.id === seat.userId);
            const isDealer = seat.dealerButton;
            const toAct = hand?.toActPlayerId === seat.userId;
            const disc = disconnected.get(seat.userId);
            const graceLeftMs = disc ? Date.parse(disc.graceEndsAt) - (now + clockOffsetMs) : 0;
            const revealed = showdownCards.get(seat.userId);
            const isMe = seat.userId === myId;
            return (
              <div
                key={seat.id}
                className="absolute z-20 flex w-28 -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1"
                style={{ left: `${pos.left}%`, top: `${pos.top}%` }}
              >
                <div
                  className={`flex w-full flex-col items-center rounded-lg border p-2 text-center ${
                    toAct ? 'border-warning bg-surface shadow-[0_0_0_2px_var(--color-warning)]' : 'border-border bg-surface'
                  } ${handPlayer?.folded ? 'opacity-50' : ''}`}
                >
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-sm font-semibold text-white">
                    {(profile?.fullName ?? '?').charAt(0).toUpperCase()}
                  </span>
                  <span className="mt-1 w-full truncate text-xs font-medium">
                    {isMe ? 'YOU' : profile ? displayName(profile) : `Seat ${seat.seatNumber}`}
                  </span>
                  <span className="tabular text-xs text-text-muted">
                    {(handPlayer ? handPlayer.chips : seat.chipBalance).toLocaleString()}
                  </span>
                  {isDealer && (
                    <span className="mt-0.5 rounded-full bg-white px-1.5 text-[10px] font-bold text-black" title="Dealer button">
                      D
                    </span>
                  )}
                  {handPlayer?.allIn && (
                    <span className="mt-0.5 rounded-full bg-danger/20 px-1.5 text-[10px] font-semibold text-danger">ALL-IN</span>
                  )}
                  {handPlayer?.folded && (
                    <span className="mt-0.5 text-[10px] font-medium text-text-muted">Folded</span>
                  )}
                  {disc && (
                    <span className="mt-0.5 rounded-full bg-warning/15 px-1.5 text-[10px] font-medium text-warning">
                      Disconnected · {Math.max(0, Math.ceil(graceLeftMs / 1000))}s grace
                    </span>
                  )}
                  {revealed && (
                    <span className="mt-1 flex gap-1">
                      <CardView card={revealed[0]} />
                      <CardView card={revealed[1]} />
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

          {/* My hole cards, large and unmistakable, bottom centre. */}
          {hand?.holeCards && (
            <div className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 flex-col items-center gap-1">
              <span className="text-[11px] uppercase tracking-wide text-text-muted">Your cards</span>
              <span className="flex gap-1.5">
                <CardView card={hand.holeCards[0]} large />
                <CardView card={hand.holeCards[1]} large />
              </span>
            </div>
          )}
          {hand !== null && !hand.holeCards && mySeat !== null && handLive && (
            <div className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 gap-1.5">
              <CardBack large />
              <CardBack large />
            </div>
          )}
        </section>

        {/* Side column: action panel, event feed, chat. */}
        <aside className="flex flex-col gap-4">
          <section className="rounded-lg border border-border bg-surface p-4" aria-label="Action panel">
            <h2 className="mb-1 text-base font-semibold">Your move</h2>
            <p className="tabular text-sm text-text-muted">
              Pot {(hand?.pot ?? 0).toLocaleString()}
              {turnRemaining !== null && hand !== null && hand.toActPlayerId !== null
                ? ` · ${hand.toActPlayerId === myId ? 'your turn' : `${nameOf(hand.toActPlayerId)} to act`} · ${turnRemaining <= 0 ? 'time up' : formatCountdown(turnRemaining)}`
                : ''}
            </p>
            {hand === null || !handLive ? (
              <div className="mt-3">
                <p className="text-sm text-text-muted">
                  {hand?.phase === 'hand-completed' ? 'Hand completed.' : 'No hand in progress yet.'}
                </p>
                {canStartHand ? (
                  <button
                    type="button"
                    disabled={startingHand}
                    onClick={startHand}
                    className="mt-3 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
                  >
                    {startingHand ? 'Starting…' : hand?.phase === 'hand-completed' ? 'Deal next hand' : 'Start hand'}
                  </button>
                ) : (
                  <p className="mt-3 text-sm text-text-muted">Waiting for the admin to start the hand.</p>
                )}
              </div>
            ) : isSpectator ? (
              <p className="mt-3 text-sm text-text-muted">You are spectating as admin — seated players act from their own screens.</p>
            ) : panel.isMyTurn ? (
              <div className="mt-3 flex flex-col gap-2">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={actionPending}
                    onClick={() => submitAction('fold')}
                    className="rounded-md bg-danger px-4 py-2 text-sm font-medium text-white transition-colors hover:opacity-90 disabled:opacity-50"
                  >
                    Fold
                  </button>
                  {panel.canCheck && (
                    <button
                      type="button"
                      disabled={actionPending}
                      onClick={() => submitAction('check')}
                      className="rounded-md border border-border bg-surface-raised px-4 py-2 text-sm font-medium transition-colors hover:bg-surface disabled:opacity-50"
                    >
                      Check
                    </button>
                  )}
                  {panel.canCall && (
                    <button
                      type="button"
                      disabled={actionPending}
                      onClick={() => submitAction('call')}
                      className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
                    >
                      Call {panel.callAmount.toLocaleString()}
                    </button>
                  )}
                  {panel.canAllIn && (
                    <button
                      type="button"
                      disabled={actionPending}
                      onClick={() => submitAction('all-in')}
                      className="rounded-md border border-warning bg-warning/15 px-4 py-2 text-sm font-medium text-warning transition-colors hover:bg-warning/25 disabled:opacity-50"
                    >
                      All-in
                    </button>
                  )}
                </div>
                {(panel.canBet || panel.canRaise) && (
                  <div className="flex items-center gap-2">
                    <label className="sr-only" htmlFor="raise-amount">
                      {panel.canBet ? 'Bet amount' : 'Raise to'}
                    </label>
                    <input
                      id="raise-amount"
                      type="number"
                      inputMode="numeric"
                      min={panel.canBet ? panel.minBet : panel.defaultRaiseTo}
                      max={panel.maxRaiseTo}
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="tabular w-28 rounded-md border border-border bg-surface-raised px-3 py-2 text-sm"
                    />
                    <button
                      type="button"
                      disabled={actionPending}
                      onClick={() => {
                        const value = Number.parseInt(amount, 10);
                        if (!Number.isFinite(value) || value <= 0) {
                          setActionError('Enter an amount first.');
                          return;
                        }
                        submitAction(panel.canBet ? 'bet' : 'raise', value);
                      }}
                      className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
                    >
                      {panel.canBet ? 'Bet' : `Raise to`}
                    </button>
                    <button
                      type="button"
                      disabled={actionPending}
                      onClick={() => setAmount(String(panel.maxRaiseTo))}
                      className="rounded-md border border-border bg-surface-raised px-3 py-2 text-xs font-medium transition-colors hover:bg-surface disabled:opacity-50"
                    >
                      Max
                    </button>
                  </div>
                )}
                <p className="text-xs text-text-muted">
                  {panel.canBet
                    ? `Minimum bet ${panel.minBet.toLocaleString()} (big blind).`
                    : panel.canRaise
                      ? `To call ${panel.toCall.toLocaleString()} · raise defaults to ${panel.defaultRaiseTo.toLocaleString()} — the server enforces the exact minimum raise.`
                      : ''}
                  Timer {TURN_TIMEOUT_MS / 1000}s per turn; running out auto-plays Check, else Fold.
                </p>
              </div>
            ) : (
              <p className="mt-3 text-sm text-text-muted">
                {hand.toActPlayerId !== null ? `${nameOf(hand.toActPlayerId)} to act.` : 'Waiting for the next street…'}
              </p>
            )}
            {actionError !== null && <p className="mt-2 text-sm text-danger">{actionError}</p>}
          </section>

          <section className="rounded-lg border border-border bg-surface p-4" aria-label="Table activity">
            <h2 className="mb-2 text-base font-semibold">Table activity</h2>
            {feed.length === 0 ? (
              <p className="text-sm text-text-muted">Actions, disconnects and results show up here.</p>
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

          {/* CHAT-01 — docked in the side column, never over the table.
              "Table" is this table only; "Tournament" reaches every
              registered player of the tournament. */}
          <section className="rounded-lg border border-border bg-surface p-4" aria-label="Chat">
            <div className="mb-2 flex items-center gap-2">
              <h2 className="text-base font-semibold">Chat</h2>
              <div className="ml-auto flex gap-1" role="tablist" aria-label="Chat scope">
                <button
                  type="button"
                  role="tab"
                  aria-selected={chatTab === 'table'}
                  onClick={() => setChatTab('table')}
                  className={`rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                    chatTab === 'table'
                      ? 'bg-primary text-white'
                      : 'border border-border bg-surface-raised hover:bg-surface'
                  }`}
                >
                  Table
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={chatTab === 'tournament'}
                  onClick={() => setChatTab('tournament')}
                  className={`rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                    chatTab === 'tournament'
                      ? 'bg-primary text-white'
                      : 'border border-border bg-surface-raised hover:bg-surface'
                  }`}
                >
                  Tournament
                </button>
              </div>
            </div>
            {chatMessages.length === 0 ? (
              <p className="text-sm text-text-muted">
                {chatTab === 'table'
                  ? 'No messages at this table yet — say hello to your table.'
                  : 'No tournament messages yet — this reaches every player.'}
              </p>
            ) : (
              <ul className="flex max-h-64 flex-col gap-2 overflow-y-auto" aria-live="polite">
                {chatMessages.map((message) => (
                  <li key={message.id} className="flex gap-2 text-sm">
                    {message.avatarUrl ? (
                      <img
                        src={message.avatarUrl}
                        alt=""
                        className="h-6 w-6 shrink-0 rounded-full object-cover"
                      />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-raised text-xs font-semibold"
                      >
                        {message.displayName.charAt(0).toUpperCase()}
                      </span>
                    )}
                    <span className="min-w-0">
                      <span className="font-medium">
                        {message.userId === myId ? 'You' : message.displayName}
                      </span>{' '}
                      <span className="text-xs text-text-muted">
                        {new Date(message.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      {/* CHAT-02 — admins can mute/unmute other players in this room. */}
                      {isAdmin && message.userId !== myId && (
                        <button
                          type="button"
                          onClick={() => toggleMute(message.userId)}
                          className="ml-2 rounded px-1 text-xs text-text-muted underline hover:text-text"
                        >
                          {(chatTab === 'table' ? mutedTableUsers : mutedTournamentUsers).has(
                            message.userId,
                          )
                            ? 'Unmute'
                            : 'Mute'}
                        </button>
                      )}
                      <span className="block break-words">{message.text}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {amMuted && (
              <p className="mt-2 text-sm text-danger">
                You are muted in this chat — an admin can unmute you.
              </p>
            )}
            <div className="mt-3 flex gap-2">
              <label className="sr-only" htmlFor="chat-input">
                {chatTab === 'table' ? 'Message the table' : 'Message the tournament'}
              </label>
              <input
                id="chat-input"
                type="text"
                value={chatDraft}
                maxLength={CHAT_MAX_LENGTH}
                onChange={(e) => setChatDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') sendChat();
                }}
                placeholder={
                  amMuted
                    ? 'You are muted in this chat'
                    : chatTab === 'table'
                      ? 'Message the table…'
                      : 'Message the tournament…'
                }
                aria-label={chatTab === 'table' ? 'Message the table' : 'Message the tournament'}
                disabled={amMuted}
                className="w-full min-w-0 flex-1 rounded-md border border-border bg-surface-raised px-3 py-2 text-sm disabled:opacity-50"
              />
              <button
                type="button"
                disabled={chatDraft.trim().length === 0 || chatSending || amMuted}
                onClick={sendChat}
                className="shrink-0 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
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
        </aside>
      </div>
    </div>
  );
}

interface TableSeatLike {
  userId: string;
  user: PublicProfile | null;
}
