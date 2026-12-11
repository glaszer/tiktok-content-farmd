import test from "node:test";
import assert from "node:assert/strict";
import {
  parseTaskId,
  validateCreateTask,
  validateIdempotencyKey,
} from "../src/contracts.ts";

test("accepts only the initial safe system ping task", () => {
  assert.deepEqual(validateCreateTask({ type: "system.ping", niche: "animals", payload: { source: "test" } }), {
    type: "system.ping",
    niche: "animals",
    payload: { source: "test" },
  });
});

test("rejects business task types until a real handler exists", () => {
  assert.throws(() => validateCreateTask({ type: "video.render" }), /unsupported_task_type/);
});

test("rejects invalid niche and non-object payload", () => {
  assert.throws(() => validateCreateTask({ type: "system.ping", niche: "other" }), /invalid_niche/);
  assert.throws(() => validateCreateTask({ type: "system.ping", payload: [] }), /payload_must_be_object/);
});

test("enforces small payloads", () => {
  assert.throws(() => validateCreateTask({ type: "system.ping", payload: { text: "x".repeat(5000) } }), /payload_too_large/);
});

test("validates idempotency keys", () => {
  assert.equal(validateIdempotencyKey("ping.test.001"), "ping.test.001");
  assert.throws(() => validateIdempotencyKey("short"), /idempotency_key_required/);
  assert.throws(() => validateIdempotencyKey("bad key value"), /invalid_characters/);
});

test("accepts UUID task IDs and rejects arbitrary strings", () => {
  assert.equal(parseTaskId("550e8400-e29b-41d4-a716-446655440000"), "550e8400-e29b-41d4-a716-446655440000");
  assert.equal(parseTaskId("../../secrets"), null);
});
