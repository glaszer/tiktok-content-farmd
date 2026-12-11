import test from "node:test";
import assert from "node:assert/strict";
import {
  getDailyAiBudget,
  markAiReservationUnknown,
  reserveDailyAiBudget,
  settleAiReservation,
} from "../src/ai-budget.ts";

class FakeD1Statement {
  constructor(db, sql) {
    this.db = db;
    this.sql = sql.replace(/\s+/g, " ").trim();
    this.values = [];
  }

  bind(...values) {
    this.values = values;
    return this;
  }

  async first() {
    if (this.sql.includes("FROM ai_daily_budgets WHERE budget_date")) {
      const row = this.db.days.get(this.values[0]);
      return row ? { ...row } : null;
    }
    return null;
  }

  async run() {
    return this.db.apply(this.sql, this.values);
  }
}

class FakeD1 {
  constructor() {
    this.days = new Map();
    this.reservations = new Map();
    this.lastChanges = 0;
  }

  prepare(sql) {
    return new FakeD1Statement(this, sql);
  }

  batch(statements) {
    // D1 batch is an atomic transaction: do not yield between statements.
    return Promise.resolve(statements.map((statement) => this.apply(statement.sql, statement.values)));
  }

  apply(sql, values) {
    let changes = 0;
    if (sql.startsWith("INSERT OR IGNORE INTO ai_daily_budgets")) {
      const [date, limit, createdAt, updatedAt] = values;
      if (!this.days.has(date)) {
        this.days.set(date, {
          budget_date: date,
          used_neurons: 0,
          reserved_neurons: 0,
          daily_limit_neurons: limit,
          created_at: createdAt,
          updated_at: updatedAt,
        });
        changes = 1;
      }
    } else if (sql.startsWith("UPDATE ai_daily_budgets SET daily_limit_neurons")) {
      const [limit, updatedAt, date] = values;
      const day = this.days.get(date);
      if (day) {
        day.daily_limit_neurons = Math.min(day.daily_limit_neurons, limit);
        day.updated_at = updatedAt;
        changes = 1;
      }
    } else if (sql.startsWith("INSERT INTO ai_generation_reservations")) {
      const [id, idempotencyKey, amount, createdAt, updatedAt, date, amountForCheck] = values;
      const day = this.days.get(date);
      const duplicate = [...this.reservations.values()].some((item) => item.idempotency_key === idempotencyKey);
      if (day && !duplicate && day.used_neurons + day.reserved_neurons + amountForCheck <= day.daily_limit_neurons) {
        this.reservations.set(id, {
          id,
          idempotency_key: idempotencyKey,
          budget_date: date,
          neuron_amount: amount,
          status: "reserved",
          created_at: createdAt,
          updated_at: updatedAt,
        });
        changes = 1;
      }
    } else if (sql.startsWith("UPDATE ai_daily_budgets SET reserved_neurons = reserved_neurons +")) {
      const [amount, updatedAt, date] = values;
      const day = this.days.get(date);
      if (this.lastChanges > 0 && day) {
        day.reserved_neurons += amount;
        day.updated_at = updatedAt;
        changes = 1;
      }
    } else if (sql.startsWith("UPDATE ai_generation_reservations SET status = 'unknown'")) {
      const [, id] = values;
      const reservation = this.reservations.get(id);
      if (reservation?.status === "reserved") {
        reservation.status = "unknown";
        reservation.updated_at = values[0];
        changes = 1;
      }
    } else if (sql.startsWith("UPDATE ai_generation_reservations SET status = ?")) {
      const [status, updatedAt, finalizedAt, id] = values;
      const reservation = this.reservations.get(id);
      if (reservation && ["reserved", "unknown"].includes(reservation.status)) {
        reservation.status = status;
        reservation.updated_at = updatedAt;
        reservation.finalized_at = finalizedAt;
        changes = 1;
      }
    } else if (sql.startsWith("UPDATE ai_daily_budgets SET reserved_neurons = MAX")) {
      const [reservationId, statusForReserve, statusForUsed, reservationForUsed, statusForUsedAgain, updatedAt] = values;
      const reservation = this.reservations.get(reservationId);
      const day = reservation ? this.days.get(reservation.budget_date) : null;
      if (this.lastChanges > 0 && day && reservation?.status === statusForReserve && statusForReserve === statusForUsed && statusForUsed === statusForUsedAgain && statusForUsed === this.reservations.get(reservationForUsed)?.status) {
        day.reserved_neurons = Math.max(0, day.reserved_neurons - reservation.neuron_amount);
        if (statusForUsed === "consumed") day.used_neurons += reservation.neuron_amount;
        day.updated_at = updatedAt;
        changes = 1;
      }
    }
    this.lastChanges = changes;
    return { success: true, meta: { changes } };
  }
}

function reserve(db, id, key, neurons = 120, dailyLimitNeurons = 240) {
  return reserveDailyAiBudget(db, {
    reservationId: id,
    idempotencyKey: key,
    neurons,
    dailyLimitNeurons,
    now: "2026-12-11T12:00:00.000Z",
  });
}

test("D1 budget reservations enforce a shared daily cap under parallel requests", async () => {
  const db = new FakeD1();
  const results = await Promise.all([
    reserve(db, "reservation-1", "image-job-0001"),
    reserve(db, "reservation-2", "image-job-0002"),
    reserve(db, "reservation-3", "image-job-0003"),
  ]);
  assert.deepEqual(results, [true, true, false]);
  assert.deepEqual(await getDailyAiBudget(db, "2026-12-11T21:00:00.000Z"), {
    budgetDate: "2026-12-11",
    usedNeurons: 0,
    reservedNeurons: 240,
    dailyLimitNeurons: 240,
  });
});

test("idempotent retries cannot reserve the same image quota twice", async () => {
  const db = new FakeD1();
  assert.equal(await reserve(db, "reservation-a", "image-job-unique"), true);
  assert.equal(await reserve(db, "reservation-b", "image-job-unique"), false);
  const budget = await getDailyAiBudget(db, "2026-12-11T12:00:00.000Z");
  assert.equal(budget.reservedNeurons, 120);
  assert.equal(db.reservations.size, 1);
});

test("unknown provider outcomes keep quota reserved until reconciliation", async () => {
  const db = new FakeD1();
  assert.equal(await reserve(db, "reservation-unknown", "image-job-unknown"), true);
  assert.equal(await markAiReservationUnknown(db, "reservation-unknown", "2026-12-11T12:01:00.000Z"), true);
  assert.equal(await settleAiReservation(db, "reservation-unknown", "consumed", "2026-12-11T12:05:00.000Z"), true);
  assert.deepEqual(await getDailyAiBudget(db, "2026-12-11T12:06:00.000Z"), {
    budgetDate: "2026-12-11",
    usedNeurons: 120,
    reservedNeurons: 0,
    dailyLimitNeurons: 240,
  });
  assert.equal(await settleAiReservation(db, "reservation-unknown", "released"), false);
});

test("confirmed no-inference failures release only their own reservation", async () => {
  const db = new FakeD1();
  assert.equal(await reserve(db, "reservation-release", "image-job-release"), true);
  assert.equal(await settleAiReservation(db, "reservation-release", "released"), true);
  assert.deepEqual(await getDailyAiBudget(db, "2026-12-11T12:00:00.000Z"), {
    budgetDate: "2026-12-11",
    usedNeurons: 0,
    reservedNeurons: 0,
    dailyLimitNeurons: 240,
  });
});
