export const AI_BUDGET_DEFAULT_DAILY_LIMIT = 2_500;
export const AI_BUDGET_HARD_DAILY_LIMIT = 2_500;

interface D1Result<T = Record<string, unknown>> {
  success: boolean;
  results?: T[];
  meta?: { changes?: number };
}

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(columnName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface AiBudgetDatabase {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

export interface AiBudgetSnapshot {
  budgetDate: string;
  usedNeurons: number;
  reservedNeurons: number;
  dailyLimitNeurons: number;
}

function isoNow(value?: string | Date): string {
  const date = value === undefined ? new Date() : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("invalid_budget_timestamp");
  return date.toISOString();
}

function utcBudgetDate(timestamp: string): string {
  return timestamp.slice(0, 10);
}

function clampDailyLimit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(Math.floor(value), AI_BUDGET_HARD_DAILY_LIMIT));
}

/**
 * Atomically reserves project quota in D1 before an inference call.
 * D1 batch is transactional; changes() links the reservation insert to the
 * counter update. Duplicate idempotency keys never reserve or spend twice.
 */
export async function reserveDailyAiBudget(
  db: AiBudgetDatabase,
  input: {
    reservationId: string;
    idempotencyKey: string;
    neurons: number;
    dailyLimitNeurons?: number;
    now?: string | Date;
  },
): Promise<boolean> {
  const timestamp = isoNow(input.now);
  const budgetDate = utcBudgetDate(timestamp);
  const limit = clampDailyLimit(input.dailyLimitNeurons ?? AI_BUDGET_DEFAULT_DAILY_LIMIT);

  if (!input.reservationId || input.reservationId.length > 128) throw new Error("invalid_reservation_id");
  if (input.idempotencyKey.length < 8 || input.idempotencyKey.length > 200) {
    throw new Error("invalid_idempotency_key");
  }
  if (!Number.isSafeInteger(input.neurons) || input.neurons < 1 || input.neurons > AI_BUDGET_HARD_DAILY_LIMIT) {
    throw new Error("invalid_reservation_amount");
  }
  if (limit < input.neurons) return false;

  const results = await db.batch([
    db.prepare(`
      INSERT OR IGNORE INTO ai_daily_budgets (
        budget_date, used_neurons, reserved_neurons, daily_limit_neurons, created_at, updated_at
      ) VALUES (?, 0, 0, ?, ?, ?)
    `).bind(budgetDate, limit, timestamp, timestamp),
    db.prepare(`
      UPDATE ai_daily_budgets
      SET daily_limit_neurons = MIN(daily_limit_neurons, ?), updated_at = ?
      WHERE budget_date = ?
    `).bind(limit, timestamp, budgetDate),
    db.prepare(`
      INSERT INTO ai_generation_reservations (
        id, idempotency_key, budget_date, neuron_amount, status, created_at, updated_at
      )
      SELECT ?, ?, budget_date, ?, 'reserved', ?, ?
      FROM ai_daily_budgets
      WHERE budget_date = ?
        AND used_neurons + reserved_neurons + ? <= daily_limit_neurons
      ON CONFLICT(idempotency_key) DO NOTHING
    `).bind(
      input.reservationId,
      input.idempotencyKey,
      input.neurons,
      timestamp,
      timestamp,
      budgetDate,
      input.neurons,
    ),
    db.prepare(`
      UPDATE ai_daily_budgets
      SET reserved_neurons = reserved_neurons + ?, updated_at = ?
      WHERE budget_date = ? AND changes() > 0
    `).bind(input.neurons, timestamp, budgetDate),
  ]);

  return (results[2]?.meta?.changes ?? 0) === 1;
}

export async function getDailyAiBudget(
  db: AiBudgetDatabase,
  now?: string | Date,
): Promise<AiBudgetSnapshot | null> {
  const timestamp = isoNow(now);
  const budgetDate = utcBudgetDate(timestamp);
  const row = await db.prepare(`
    SELECT budget_date, used_neurons, reserved_neurons, daily_limit_neurons
    FROM ai_daily_budgets WHERE budget_date = ? LIMIT 1
  `).bind(budgetDate).first<{
    budget_date: string;
    used_neurons: number;
    reserved_neurons: number;
    daily_limit_neurons: number;
  }>();

  if (!row) return null;
  return {
    budgetDate: row.budget_date,
    usedNeurons: row.used_neurons,
    reservedNeurons: row.reserved_neurons,
    dailyLimitNeurons: row.daily_limit_neurons,
  };
}

/**
 * Marks an inference outcome as unknown without releasing its quota. This is
 * the safe state after timeouts or malformed provider responses.
 */
export async function markAiReservationUnknown(
  db: AiBudgetDatabase,
  reservationId: string,
  now?: string | Date,
): Promise<boolean> {
  const timestamp = isoNow(now);
  const result = await db.prepare(`
    UPDATE ai_generation_reservations
    SET status = 'unknown', updated_at = ?
    WHERE id = ? AND status = 'reserved'
  `).bind(timestamp, reservationId).run();
  return (result.meta?.changes ?? 0) === 1;
}

/**
 * Reconciles a held reservation. Only a confirmed success consumes quota;
 * release is permitted only after proving the provider did not run inference.
 */
export async function settleAiReservation(
  db: AiBudgetDatabase,
  reservationId: string,
  outcome: "consumed" | "released",
  now?: string | Date,
): Promise<boolean> {
  const timestamp = isoNow(now);
  const results = await db.batch([
    db.prepare(`
      UPDATE ai_generation_reservations
      SET status = ?, updated_at = ?, finalized_at = ?
      WHERE id = ? AND status IN ('reserved', 'unknown')
    `).bind(outcome, timestamp, timestamp, reservationId),
    db.prepare(`
      UPDATE ai_daily_budgets
      SET reserved_neurons = MAX(0, reserved_neurons - COALESCE((
            SELECT neuron_amount FROM ai_generation_reservations WHERE id = ? AND status = ?
          ), 0)),
          used_neurons = used_neurons + CASE WHEN ? = 'consumed' THEN COALESCE((
            SELECT neuron_amount FROM ai_generation_reservations WHERE id = ? AND status = ?
          ), 0) ELSE 0 END,
          updated_at = ?
      WHERE budget_date = (
        SELECT budget_date FROM ai_generation_reservations WHERE id = ? AND status = ?
      ) AND changes() > 0
    `).bind(
      reservationId,
      outcome,
      outcome,
      reservationId,
      outcome,
      timestamp,
      reservationId,
      outcome,
    ),
  ]);
  return (results[0]?.meta?.changes ?? 0) === 1;
}
