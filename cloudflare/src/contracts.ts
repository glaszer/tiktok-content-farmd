export type Niche = "girls" | "animals";

export interface CreateTaskInput {
  type: "system.ping";
  niche?: Niche;
  payload?: Record<string, unknown>;
}

export interface TaskMessage {
  task_id: string;
}

const MAX_PAYLOAD_BYTES = 4_096;
const ALLOWED_TASK_TYPES = new Set(["system.ping"]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateCreateTask(value: unknown): CreateTaskInput {
  if (!isRecord(value)) {
    throw new Error("request_body_must_be_object");
  }

  if (typeof value.type !== "string" || !ALLOWED_TASK_TYPES.has(value.type)) {
    throw new Error("unsupported_task_type");
  }

  if (value.niche !== undefined && value.niche !== "girls" && value.niche !== "animals") {
    throw new Error("invalid_niche");
  }

  const payload = value.payload === undefined ? {} : value.payload;
  if (!isRecord(payload)) {
    throw new Error("payload_must_be_object");
  }

  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
  if (payloadBytes > MAX_PAYLOAD_BYTES) {
    throw new Error("payload_too_large");
  }

  return {
    type: "system.ping",
    ...(value.niche === undefined ? {} : { niche: value.niche as Niche }),
    payload,
  };
}

export function validateIdempotencyKey(value: string | null): string {
  if (!value || value.length < 8 || value.length > 200) {
    throw new Error("idempotency_key_required_8_to_200_chars");
  }
  if (!/^[A-Za-z0-9._:-]+$/.test(value)) {
    throw new Error("idempotency_key_has_invalid_characters");
  }
  return value;
}

export function parseTaskId(value: string): string | null {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}
