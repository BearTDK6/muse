import { randomInt, randomUUID } from 'node:crypto';

/**
 * TRN-04 — poker tables behind `POST /api/admin/tournaments/:id/start`
 * and `GET /api/tournaments/:id/tables` (PRD §Module 02, §5 "Quy tắc chia
 * bàn", docs/api-contract.md §1.7).
 *
 * The HTTP layer only depends on the `TableStore` interface, so tests run
 * against `InMemoryTableStore` while production wires the Prisma store
 * (`db.ts`). Tables live in the `PokerTable` table from DB-02; the
 * dealer button is stored as `PokerTable.dealerSeatNumber` (TRN-04
 * migration) — one button per table, on a random seat (CSPRNG, PRD §10).
 *
 * Rules (acceptance: starting with 20 registered players creates 4
 * tables of 5; registration closes at start):
 * - Seating uses `balanceTables` from the poker engine (max 6 per
 *   table, sizes differ by at most 1) over the tournament's active
 *   registrations (`REGISTERED` + `CHECKED_IN`, oldest first). A
 *   registered-but-not-checked-in player is still seated: the
 *   acceptance counts *registered* players, and check-in state stays
 *   visible in the waiting room.
 * - Every seat starts with the tournament's `startingChips` and is
 *   active (`isActive`); seat numbers are 1-based within a table.
 * - `createTables` is idempotent for a tournament: if tables already
 *   exist (e.g. a previous start crashed after creating them but
 *   before flipping the status), the existing tables are returned
 *   instead of creating duplicates — the `@@unique([tournamentId,
 *   tableNumber])` constraint is the backstop, and a second start on a
 *   `STARTING` tournament is rejected by the HTTP layer before it
 *   gets here.
 */

export type TableStatus = 'WAITING' | 'PLAYING' | 'CLOSED';

export interface TableSeatRecord {
  id: string;
  tableId: string;
  userId: string;
  seatNumber: number;
  chipBalance: number;
  isActive: boolean;
}

export interface TableRecord {
  id: string;
  tournamentId: string;
  tableNumber: number;
  status: TableStatus;
  /** 1-based seat number holding the dealer button (one per table). */
  dealerSeatNumber: number | null;
  seats: TableSeatRecord[];
  createdAt: Date;
}

export interface PublicTableSeat {
  id: string;
  tableId: string;
  userId: string;
  seatNumber: number;
  chipBalance: number;
  isActive: boolean;
  /** True for the one seat holding this table's dealer button. */
  dealerButton: boolean;
}

export interface PublicTable {
  id: string;
  tournamentId: string;
  tableNumber: number;
  status: TableStatus;
  dealerSeatNumber: number | null;
  seats: PublicTableSeat[];
  createdAt: string;
}

export function toPublicTable(t: TableRecord): PublicTable {
  return {
    id: t.id,
    tournamentId: t.tournamentId,
    tableNumber: t.tableNumber,
    status: t.status,
    dealerSeatNumber: t.dealerSeatNumber,
    seats: t.seats.map((s) => ({
      id: s.id,
      tableId: s.tableId,
      userId: s.userId,
      seatNumber: s.seatNumber,
      chipBalance: s.chipBalance,
      isActive: s.isActive,
      dealerButton: t.dealerSeatNumber !== null && s.seatNumber === t.dealerSeatNumber,
    })),
    createdAt: t.createdAt.toISOString(),
  };
}

export interface SeatChipUpdate {
  userId: string;
  chipBalance: number;
  isActive: boolean;
}

export interface TableStore {
  /**
   * Create one table per group (table numbers 1..N in group order) with
   * one seat per player (seat numbers 1..size in group order), each
   * seat funded with `startingChips`, and a random dealer seat per
   * table. Idempotent per tournament: returns the existing tables when
   * any already exist. All rows are written together (Prisma: one
   * transaction; in-memory: no await between check and insert).
   */
  createTables(
    tournamentId: string,
    groups: readonly (readonly string[])[],
    startingChips: number,
  ): Promise<TableRecord[]>;
  /** Tables of a tournament, by table number. Empty when not started. */
  listByTournament(tournamentId: string): Promise<TableRecord[]>;
  /** One table by id, or null. WS-01 — the gateway resolves `game:join_table` by table id. */
  findById(id: string): Promise<TableRecord | null>;
  /**
   * LB-01 — persist one hand's result to its table's seats: each
   * player's chips after the hand, and `isActive: false` for the
   * players who hit 0 (eliminated). All updates land together
   * (Prisma: one transaction; in-memory: no await between the reads
   * and the writes). Returns the updated table, or null when the table
   * does not exist. An update for a user with no seat at this table is
   * ignored — a hand only ever carries its own table's players.
   */
  updateSeats(tableId: string, updates: readonly SeatChipUpdate[]): Promise<TableRecord | null>;
}

/** Pick a random 1-based dealer seat for a table of `size` players. */
export function pickDealerSeatNumber(size: number): number {
  return randomInt(size) + 1;
}

export class InMemoryTableStore implements TableStore {
  private byId = new Map<string, TableRecord>();

  async createTables(
    tournamentId: string,
    groups: readonly (readonly string[])[],
    startingChips: number,
  ): Promise<TableRecord[]> {
    const existing = await this.listByTournament(tournamentId);
    if (existing.length > 0) return existing;
    // No await between this check and the inserts below, so the check
    // and the writes are atomic within one synchronous turn.
    const now = new Date();
    const created: TableRecord[] = [];
    groups.forEach((group, index) => {
      const table: TableRecord = {
        id: randomUUID(),
        tournamentId,
        tableNumber: index + 1,
        status: 'WAITING',
        dealerSeatNumber: group.length > 0 ? pickDealerSeatNumber(group.length) : null,
        seats: group.map((userId, seatIndex) => ({
          id: randomUUID(),
          tableId: '',
          userId,
          seatNumber: seatIndex + 1,
          chipBalance: startingChips,
          isActive: true,
        })),
        createdAt: now,
      };
      table.seats.forEach((seat) => {
        seat.tableId = table.id;
      });
      this.byId.set(table.id, table);
      created.push(table);
    });
    return created;
  }

  async listByTournament(tournamentId: string): Promise<TableRecord[]> {
    return [...this.byId.values()]
      .filter((t) => t.tournamentId === tournamentId)
      .sort((a, b) => a.tableNumber - b.tableNumber);
  }

  async findById(id: string): Promise<TableRecord | null> {
    return this.byId.get(id) ?? null;
  }

  async updateSeats(tableId: string, updates: readonly SeatChipUpdate[]): Promise<TableRecord | null> {
    const table = this.byId.get(tableId);
    if (!table) return null;
    // No await between the lookup and the writes, so the read and the
    // writes are atomic within one synchronous turn.
    for (const update of updates) {
      const seat = table.seats.find((candidate) => candidate.userId === update.userId);
      if (!seat) continue;
      seat.chipBalance = update.chipBalance;
      seat.isActive = update.isActive;
    }
    return table;
  }
}
