import {
  isRecord,
  parseTaskId,
  validateCreateTask,
  validateIdempotencyKey,
  type TaskMessage,
} from "./contracts.ts";
import {
  getDailyAiBudget,
  markAiReservationUnknown,
  reserveDailyAiBudget,
  settleAiReservation,
} from "./ai-budget.ts";
import {
  generateFluxImage,
  RESERVED_NEURONS_PER_IMAGE,
  WorkersAiProviderError,
} from "../../packages/providers/src/workers-ai.ts";

interface D1Result<T = Record<string, unknown>> {
  success: boolean;
  results?: T[];
  meta?: { changes?: number };
}

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(columnName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

interface QueueProducer<T> {
  send(message: T, options?: { contentType?: "json" | "text" | "bytes" }): Promise<void>;
}

interface QueueMessage<T> {
  id: string;
  body: T;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

interface QueueBatch<T> {
  queue: string;
  messages: QueueMessage<T>[];
}

interface WorkersAiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

interface R2BucketBinding {
  head(key: string): Promise<{
    key: string;
    size: number;
    etag: string;
    httpMetadata?: { contentType?: string };
  } | null>;
  put(key: string, value: ArrayBuffer | ArrayBufferView | string, options?: {
    httpMetadata?: { contentType?: string; cacheControl?: string };
    customMetadata?: Record<string, string>;
  }): Promise<unknown>;
  delete(key: string): Promise<void>;
}

interface Env {
  DB: D1Database;
  TASK_QUEUE: QueueProducer<TaskMessage>;
  AI?: WorkersAiBinding;
  MEDIA_BUCKET?: R2BucketBinding;
  ADMIN_TOKEN: string;
  ALLOWED_ORIGIN?: string;
  WORKERS_AI_ENABLED?: string;
  WORKERS_AI_DAILY_NEURON_LIMIT?: string;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

const encoder = new TextEncoder();
const MAX_BODY_BYTES = 8_192;
const OUTBOX_BATCH_SIZE = 10;
const LEASE_SECONDS = 60;
const MAX_MEDIA_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_RENDER_UPLOAD_BYTES = 512 * 1024 * 1024;
const MEDIA_TYPES = {
  "image/jpeg": { kind: "image", extension: "jpg" },
  "image/png": { kind: "image", extension: "png" },
  "image/webp": { kind: "image", extension: "webp" },
  "video/mp4": { kind: "video", extension: "mp4" },
  "audio/mpeg": { kind: "audio", extension: "mp3" },
  "audio/mp4": { kind: "audio", extension: "m4a" },
} as const;

function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

function corsHeaders(request: Request, env: Env): HeadersInit {
  const origin = request.headers.get("Origin");
  if (!origin || !env.ALLOWED_ORIGIN || origin !== env.ALLOWED_ORIGIN) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "Authorization,Content-Type,Idempotency-Key,X-Media-Niche",
    "vary": "Origin",
  };
}

function unauthorized(): Response {
  return json({ error: "unauthorized" }, 401, { "www-authenticate": "Bearer" });
}

function authorized(request: Request, env: Env): boolean {
  if (!env.ADMIN_TOKEN) return false;
  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return false;
  const provided = encoder.encode(match[1]);
  const expected = encoder.encode(env.ADMIN_TOKEN);
  if (provided.byteLength !== expected.byteLength) return false;
  let difference = 0;
  for (let i = 0; i < provided.byteLength; i += 1) difference |= provided[i] ^ expected[i];
  return difference === 0;
}

async function readJsonBody(request: Request): Promise<unknown> {
  const contentLength = Number(request.headers.get("Content-Length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    throw new Error("request_body_too_large");
  }
  if (!request.body) throw new Error("invalid_json");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new Error("request_body_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(bytes);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("invalid_json");
  }
}

async function health(env: Env): Promise<Response> {
  try {
    const result = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    if (result?.ok !== 1) return json({ ok: false, database: "unexpected_result" }, 503);
    return json({ ok: true, service: "tiktok-content-farm", database: "ok" });
  } catch {
    return json({ ok: false, database: "unavailable" }, 503);
  }
}

function getAiStatus(request: Request, env: Env): Response {
  if (!authorized(request, env)) return unauthorized();
  const configuredLimit = Number.parseInt(env.WORKERS_AI_DAILY_NEURON_LIMIT ?? "2500", 10);
  const dailyNeuronLimit = Number.isFinite(configuredLimit)
    ? Math.max(0, Math.min(configuredLimit, 2_500))
    : 0;
  return json({
    provider: "cloudflare-workers-ai",
    model: "@cf/black-forest-labs/flux-1-schnell",
    capability: "text-to-image",
    binding_configured: Boolean(env.AI),
    generation_enabled: env.WORKERS_AI_ENABLED === "true",
    daily_project_neuron_limit: dailyNeuronLimit,
    reserved_neurons_per_image: 120,
    maximum_reserved_image_calls_per_day: Math.floor(dailyNeuronLimit / 120),
    automatic_paid_fallback: false,
  });
}

async function getAiBudget(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return unauthorized();
  try {
    const budget = await getDailyAiBudget(env.DB);
    const configuredLimit = Number.parseInt(env.WORKERS_AI_DAILY_NEURON_LIMIT ?? "2500", 10);
    const emptyLimit = Number.isFinite(configuredLimit)
      ? Math.max(0, Math.min(configuredLimit, 2_500))
      : 0;
    const snapshot = budget ?? {
      budgetDate: new Date().toISOString().slice(0, 10),
      usedNeurons: 0,
      reservedNeurons: 0,
      dailyLimitNeurons: emptyLimit,
    };
    return json({
      budget_date_utc: snapshot.budgetDate,
      used_neurons: snapshot.usedNeurons,
      reserved_neurons: snapshot.reservedNeurons,
      daily_project_neuron_limit: snapshot.dailyLimitNeurons,
      remaining_neurons: Math.max(0, snapshot.dailyLimitNeurons - snapshot.usedNeurons - snapshot.reservedNeurons),
      generation_enabled: env.WORKERS_AI_ENABLED === "true",
    });
  } catch {
    return json({ error: "ai_budget_unavailable" }, 503);
  }
}

function getMediaStatus(request: Request, env: Env): Response {
  if (!authorized(request, env)) return unauthorized();
  return json({
    provider: "cloudflare-r2",
    bucket_binding_configured: Boolean(env.MEDIA_BUCKET),
    bucket_name: env.MEDIA_BUCKET ? "tiktok-content-farm-media" : null,
    media_upload_enabled: true,
    public_access_enabled: false,
  });
}

async function readBinaryBody(request: Request, maxBytes: number): Promise<Uint8Array> {
  const contentLength = Number(request.headers.get("Content-Length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) throw new Error("media_too_large");
  if (!request.body) throw new Error("empty_media_body");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("media_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) throw new Error("empty_media_body");
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function uploadMedia(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return unauthorized();
  if (!env.MEDIA_BUCKET) return json({ error: "media_storage_unavailable" }, 503);

  const mimeType = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  const mediaType = MEDIA_TYPES[mimeType as keyof typeof MEDIA_TYPES];
  if (!mediaType) return json({ error: "unsupported_media_type" }, 415);

  const nicheHeader = request.headers.get("X-Media-Niche");
  const niche = nicheHeader === "girls" || nicheHeader === "animals" ? nicheHeader : null;
  if (nicheHeader && !niche) return json({ error: "invalid_media_niche" }, 400);

  const id = request.headers.get("Idempotency-Key") ?? crypto.randomUUID();
  if (!/^[a-zA-Z0-9._:-]{8,200}$/.test(id)) return json({ error: "invalid_idempotency_key" }, 400);
  const idempotencyKey = `upload:${id}`;
  const assetId = crypto.randomUUID();
  // Each attempt gets its own object key. D1's unique idempotency index below
  // chooses the winner; a losing concurrent request can then delete only its
  // own object without ever removing the winner's R2 object.
  const objectKey = `assets/${niche ?? "shared"}/${assetId}.${mediaType.extension}`;
  const now = new Date().toISOString();

  try {
    const existing = await env.DB.prepare(`
      SELECT id, niche, asset_kind, bucket, object_key, mime_type, size_bytes, sha256, created_at
      FROM media_assets WHERE idempotency_key = ? LIMIT 1
    `).bind(idempotencyKey).first<Record<string, unknown>>();
    if (existing) return json({ asset: existing, reused: true }, 200);

    const priorReservation = await env.DB.prepare(`
      SELECT id, status FROM ai_generation_reservations WHERE idempotency_key = ? LIMIT 1
    `).bind(idempotencyKey).first<{ id: string; status: string }>();
    if (priorReservation) {
      return json({ error: "generation_already_started_reconciliation_required" }, 409);
    }

    const bytes = await readBinaryBody(request, MAX_MEDIA_UPLOAD_BYTES);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");

    await env.MEDIA_BUCKET.put(objectKey, bytes, {
      httpMetadata: { contentType: mimeType, cacheControl: "private, no-store" },
      customMetadata: { assetId, sha256, niche: niche ?? "shared", source: "admin-upload" },
    });

    try {
      await env.DB.prepare(`
        INSERT INTO media_assets (
          id, niche, asset_kind, bucket, object_key, mime_type, size_bytes,
          sha256, idempotency_key, source_provider, rights_json, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin-upload', '{}', '{}', ?)
      `).bind(
        assetId, niche, mediaType.kind, "tiktok-content-farm-media", objectKey,
        mimeType, bytes.byteLength, sha256, idempotencyKey, now,
      ).run();
    } catch {
      await env.MEDIA_BUCKET.delete(objectKey).catch(() => undefined);
      // A concurrent request may have won the unique idempotency-key insert.
      // Return that durable asset rather than treating the race as a failure.
      const winner = await env.DB.prepare(`
        SELECT id, niche, asset_kind, bucket, object_key, mime_type, size_bytes, sha256, created_at
        FROM media_assets WHERE idempotency_key = ? LIMIT 1
      `).bind(idempotencyKey).first<Record<string, unknown>>().catch(() => null);
      if (winner) return json({ asset: winner, reused: true }, 200);
      return json({ error: "media_metadata_persist_failed" }, 503);
    }

    return json({
      asset: {
        id: assetId,
        niche,
        asset_kind: mediaType.kind,
        bucket: "tiktok-content-farm-media",
        object_key: objectKey,
        mime_type: mimeType,
        size_bytes: bytes.byteLength,
        sha256,
        created_at: now,
      },
      reused: false,
    }, 201);
  } catch (error) {
    const code = error instanceof Error ? error.message : "media_upload_failed";
    if (code === "media_too_large") return json({ error: code }, 413);
    if (code === "empty_media_body") return json({ error: code }, 400);
    return json({ error: "media_upload_failed" }, 503);
  }
}

async function registerRenderedMedia(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return unauthorized();
  if (!env.MEDIA_BUCKET) return json({ error: "media_storage_unavailable" }, 503);

  let input: unknown;
  try {
    input = await readJsonBody(request);
  } catch (error) {
    const code = error instanceof Error ? error.message : "invalid_request";
    return json({ error: code }, code === "request_body_too_large" ? 413 : 400);
  }
  if (!isRecord(input) || typeof input.object_key !== "string") {
    return json({ error: "invalid_render_asset" }, 400);
  }
  const objectKey = input.object_key;
  const niche = input.niche === "girls" || input.niche === "animals" ? input.niche : null;
  const renderPrefix = niche ? `renders/${niche}/` : "";
  const renderFilename = niche && objectKey.startsWith(renderPrefix) ? objectKey.slice(renderPrefix.length) : "";
  if (!niche || objectKey.length > 240 || !/^[A-Za-z0-9_-]{8,180}\.mp4$/.test(renderFilename)) {
    return json({ error: "invalid_render_asset" }, 400);
  }

  const requestKey = request.headers.get("Idempotency-Key") ?? "";
  if (!/^[a-zA-Z0-9._:-]{8,180}$/.test(requestKey)) return json({ error: "invalid_idempotency_key" }, 400);
  const idempotencyKey = `render:${requestKey}`;
  const assetId = crypto.randomUUID();
  const now = new Date().toISOString();

  try {
    const existing = await env.DB.prepare(`
      SELECT id, niche, asset_kind, bucket, object_key, mime_type, size_bytes, sha256, created_at
      FROM media_assets WHERE idempotency_key = ? LIMIT 1
    `).bind(idempotencyKey).first<Record<string, unknown>>();
    if (existing) {
      if (existing.object_key !== objectKey) return json({ error: "render_idempotency_key_conflict" }, 409);
      return json({ asset: existing, reused: true }, 200);
    }

    const objectOwner = await env.DB.prepare(`
      SELECT id FROM media_assets
      WHERE bucket = 'tiktok-content-farm-media' AND object_key = ? LIMIT 1
    `).bind(objectKey).first<{ id: string }>();
    if (objectOwner) return json({ error: "render_object_already_registered" }, 409);

    const object = await env.MEDIA_BUCKET.head(objectKey);
    if (!object) return json({ error: "render_object_not_found" }, 404);
    if (object.httpMetadata?.contentType?.toLowerCase() !== "video/mp4") {
      return json({ error: "invalid_render_content_type" }, 415);
    }
    if (!Number.isSafeInteger(object.size) || object.size <= 0 || object.size > MAX_RENDER_UPLOAD_BYTES) {
      return json({ error: "invalid_render_size" }, 413);
    }

    try {
      await env.DB.prepare(`
        INSERT INTO media_assets (
          id, niche, asset_kind, bucket, object_key, mime_type, size_bytes,
          sha256, idempotency_key, source_provider, rights_json, metadata_json, created_at
        ) VALUES (?, ?, 'video', 'tiktok-content-farm-media', ?, 'video/mp4', ?, NULL, ?,
          'github-actions-hyperframes', '{}', ?, ?)
      `).bind(
        assetId, niche, objectKey, object.size, idempotencyKey,
        JSON.stringify({ pipeline: "hyperframes", upload: "wrangler-r2", etag: object.etag }), now,
      ).run();
    } catch {
      const winner = await env.DB.prepare(`
        SELECT id, niche, asset_kind, bucket, object_key, mime_type, size_bytes, sha256, created_at
        FROM media_assets WHERE idempotency_key = ? LIMIT 1
      `).bind(idempotencyKey).first<Record<string, unknown>>().catch(() => null);
      if (winner) {
        if (winner.object_key !== objectKey) await env.MEDIA_BUCKET.delete(objectKey).catch(() => undefined);
        return json({ asset: winner, reused: true }, 200);
      }
      const objectOwner = await env.DB.prepare(`
        SELECT id FROM media_assets
        WHERE bucket = 'tiktok-content-farm-media' AND object_key = ? LIMIT 1
      `).bind(objectKey).first<{ id: string }>().catch(() => null);
      if (objectOwner) return json({ error: "render_object_already_registered" }, 409);
      await env.MEDIA_BUCKET.delete(objectKey).catch(() => undefined);
      return json({ error: "render_metadata_persist_failed" }, 503);
    }

    return json({
      asset: {
        id: assetId,
        niche,
        asset_kind: "video",
        bucket: "tiktok-content-farm-media",
        object_key: objectKey,
        mime_type: "video/mp4",
        size_bytes: object.size,
        sha256: null,
        created_at: now,
      },
      reused: false,
    }, 201);
  } catch {
    return json({ error: "render_registration_unavailable" }, 503);
  }
}

async function generateAiImage(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return unauthorized();
  if (env.WORKERS_AI_ENABLED !== "true") return json({ error: "generation_disabled" }, 503);
  if (!env.AI || !env.MEDIA_BUCKET) return json({ error: "ai_or_media_binding_unavailable" }, 503);

  let input: unknown;
  try {
    input = await readJsonBody(request);
  } catch (error) {
    const code = error instanceof Error ? error.message : "invalid_request";
    return json({ error: code }, code === "request_body_too_large" ? 413 : 400);
  }
  if (!isRecord(input) || typeof input.prompt !== "string") return json({ error: "invalid_prompt" }, 400);
  const prompt = input.prompt.trim();
  if (!prompt || prompt.length > 2_048) return json({ error: "invalid_prompt" }, 400);
  const niche = input.niche === "girls" || input.niche === "animals" ? input.niche : null;
  if (!niche) return json({ error: "invalid_niche" }, 400);

  const requestKey = request.headers.get("Idempotency-Key") ?? "";
  if (!/^[a-zA-Z0-9._:-]{8,180}$/.test(requestKey)) return json({ error: "invalid_idempotency_key" }, 400);
  const idempotencyKey = `flux:${requestKey}`;
  const reservationId = crypto.randomUUID();
  const assetId = crypto.randomUUID();
  const objectKey = `generated/${niche}/${assetId}.png`;
  const configuredLimit = Number.parseInt(env.WORKERS_AI_DAILY_NEURON_LIMIT ?? "2500", 10);
  const dailyLimitNeurons = Number.isFinite(configuredLimit)
    ? Math.max(0, Math.min(configuredLimit, 2_500))
    : 0;

  try {
    const existing = await env.DB.prepare(`
      SELECT id, niche, asset_kind, bucket, object_key, mime_type, size_bytes, sha256, created_at
      FROM media_assets WHERE idempotency_key = ? LIMIT 1
    `).bind(idempotencyKey).first<Record<string, unknown>>();
    if (existing) return json({ asset: existing, reused: true }, 200);

    const snapshot = await getDailyAiBudget(env.DB) ?? {
      budgetDate: new Date().toISOString().slice(0, 10),
      usedNeurons: 0,
      reservedNeurons: 0,
      dailyLimitNeurons,
    };
    const generated = await generateFluxImage({
      enabled: true,
      ai: env.AI,
      prompt,
      budget: {
        usedNeurons: snapshot.usedNeurons,
        reservedNeurons: snapshot.reservedNeurons,
        dailyLimitNeurons: Math.min(snapshot.dailyLimitNeurons, dailyLimitNeurons),
      },
      reserveBudget: (neurons) => reserveDailyAiBudget(env.DB, {
        reservationId,
        idempotencyKey,
        neurons,
        dailyLimitNeurons,
      }),
    });

    // Inference has completed: consume the held quota before downstream storage.
    // A storage failure must not refund a real provider call.
    let settled = false;
    try {
      settled = await settleAiReservation(env.DB, reservationId, "consumed");
    } catch {
      settled = false;
    }
    if (!settled) {
      await markAiReservationUnknown(env.DB, reservationId).catch(() => false);
      return json({ error: "ai_budget_settlement_unknown" }, 503);
    }

    let bytes: Uint8Array;
    try {
      const binary = atob(generated.imageBase64);
      if (!binary.length || binary.length > MAX_MEDIA_UPLOAD_BYTES) throw new Error("invalid_image_size");
      bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    } catch {
      return json({ error: "invalid_generated_image" }, 502);
    }

    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    await env.MEDIA_BUCKET.put(objectKey, bytes, {
      httpMetadata: { contentType: "image/png", cacheControl: "private, no-store" },
      customMetadata: { assetId, sha256, niche, source: "cloudflare-workers-ai", model: generated.model },
    });

    const now = new Date().toISOString();
    try {
      await env.DB.prepare(`
        INSERT INTO media_assets (
          id, niche, asset_kind, bucket, object_key, mime_type, size_bytes,
          sha256, idempotency_key, source_provider, rights_json, metadata_json, created_at
        ) VALUES (?, ?, 'image', ?, ?, 'image/png', ?, ?, ?, 'cloudflare-workers-ai', '{}', ?, ?)
      `).bind(
        assetId, niche, "tiktok-content-farm-media", objectKey, bytes.byteLength,
        sha256, idempotencyKey, JSON.stringify({ model: generated.model, prompt }), now,
      ).run();
    } catch {
      await env.MEDIA_BUCKET.delete(objectKey).catch(() => undefined);
      return json({ error: "generated_asset_metadata_persist_failed" }, 503);
    }

    return json({
      asset: {
        id: assetId,
        niche,
        asset_kind: "image",
        bucket: "tiktok-content-farm-media",
        object_key: objectKey,
        mime_type: "image/png",
        size_bytes: bytes.byteLength,
        sha256,
        created_at: now,
      },
      model: generated.model,
      reserved_neurons: RESERVED_NEURONS_PER_IMAGE,
      reused: false,
    }, 201);
  } catch (error) {
    if (error instanceof WorkersAiProviderError) {
      if (error.code === "PROVIDER_ERROR" || error.code === "INVALID_PROVIDER_RESPONSE") {
        await markAiReservationUnknown(env.DB, reservationId).catch(() => false);
      }
      if (error.code === "DAILY_FREE_QUOTA_EXHAUSTED") {
        const priorReservation = await env.DB.prepare(`
          SELECT id FROM ai_generation_reservations WHERE idempotency_key = ? LIMIT 1
        `).bind(idempotencyKey).first<{ id: string }>().catch(() => null);
        if (priorReservation) {
          return json({ error: "generation_already_started_reconciliation_required" }, 409);
        }
      }
      const status = error.code === "DAILY_FREE_QUOTA_EXHAUSTED" ? 429
        : error.code === "INVALID_PROMPT" ? 400 : 503;
      const code = error.code === "DAILY_FREE_QUOTA_EXHAUSTED" ? "daily_ai_budget_exhausted"
        : error.code === "INVALID_PROMPT" ? "invalid_prompt" : "ai_provider_failed";
      return json({ error: code }, status);
    }
    return json({ error: "ai_generation_failed" }, 503);
  }
}

async function createTask(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return unauthorized();

  let input;
  let idempotencyKey: string;
  try {
    input = validateCreateTask(await readJsonBody(request));
    idempotencyKey = validateIdempotencyKey(request.headers.get("Idempotency-Key"));
  } catch (error) {
    const code = error instanceof Error ? error.message : "invalid_request";
    return json({ error: code }, code === "request_body_too_large" ? 413 : 400);
  }

  const now = new Date().toISOString();
  const taskId = crypto.randomUUID();
  const outboxId = crypto.randomUUID();

  try {
    const transaction = await env.DB.batch([
      env.DB.prepare(`
      INSERT OR IGNORE INTO task_runs (
        id, task_type, niche, idempotency_key, status, priority,
        payload_json, attempt_count, max_attempts, available_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'queued', 100, ?, 0, 2, ?, ?, ?)
      `).bind(
      taskId,
      input.type,
      input.niche ?? null,
      idempotencyKey,
      JSON.stringify(input.payload ?? {}),
      now,
      now,
      now,
      ),
      env.DB.prepare(`
        INSERT INTO task_outbox (id, task_id, event_type, payload_json, status, created_at)
        SELECT ?, id, 'task.queued', ?, 'pending', ?
        FROM task_runs
        WHERE idempotency_key = ? AND changes() > 0
      `).bind(outboxId, JSON.stringify({ task_id: taskId }), now, idempotencyKey),
      env.DB.prepare(`
        INSERT INTO task_events (task_id, event_type, details_json, created_at)
        SELECT id, 'task.queued', ?, ?
        FROM task_runs
        WHERE idempotency_key = ? AND EXISTS (
          SELECT 1 FROM task_outbox WHERE id = ?
        )
      `).bind(JSON.stringify({ source: "api" }), now, idempotencyKey, outboxId),
    ]);

    const created = (transaction[0]?.meta?.changes ?? 0) > 0;
    if (created) {
      try {
        await env.TASK_QUEUE.send({ task_id: taskId });
        await env.DB.prepare(`
          UPDATE task_outbox SET status = 'dispatched', dispatched_at = ? WHERE id = ? AND status = 'pending'
        `).bind(new Date().toISOString(), outboxId).run();
      } catch {
        // The durable outbox remains pending; a scheduled dispatcher can enqueue it later.
        await env.DB.prepare(`
          UPDATE task_outbox SET attempt_count = attempt_count + 1, last_error = 'queue_send_failed'
          WHERE id = ? AND status = 'pending'
        `).bind(outboxId).run().catch(() => undefined);
      }
    }

    const existing = await env.DB.prepare(`
      SELECT id, task_type, niche, status, created_at, updated_at
      FROM task_runs WHERE idempotency_key = ? LIMIT 1
    `).bind(idempotencyKey).first<Record<string, unknown>>();

    if (!existing) return json({ error: "task_persist_failed" }, 503);
    return json({ task: existing, created }, created ? 202 : 200);
  } catch {
    return json({ error: "task_storage_unavailable" }, 503);
  }
}

async function getTask(request: Request, env: Env, taskId: string): Promise<Response> {
  if (!authorized(request, env)) return unauthorized();
  const id = parseTaskId(taskId);
  if (!id) return json({ error: "invalid_task_id" }, 400);
  try {
    const task = await env.DB.prepare(`
      SELECT id, task_type, niche, status, attempt_count, max_attempts,
        error_code, created_at, updated_at, started_at, completed_at
      FROM task_runs WHERE id = ? LIMIT 1
    `).bind(id).first<Record<string, unknown>>();
    if (!task) return json({ error: "task_not_found" }, 404);
    return json({ task });
  } catch {
    return json({ error: "task_storage_unavailable" }, 503);
  }
}

async function dispatchOutbox(env: Env): Promise<void> {
  const pending = await env.DB.prepare(`
    SELECT id, task_id, payload_json
    FROM task_outbox WHERE status = 'pending'
    ORDER BY created_at ASC LIMIT ?
  `).bind(OUTBOX_BATCH_SIZE).all<Record<string, string>>();

  for (const row of pending.results ?? []) {
    const taskId = parseTaskId(row.task_id);
    if (!taskId) {
      await env.DB.prepare("UPDATE task_outbox SET status = 'failed', last_error = 'invalid_task_id' WHERE id = ?")
        .bind(row.id).run();
      continue;
    }
    try {
      const payload = JSON.parse(row.payload_json) as unknown;
      if (!isRecord(payload) || payload.task_id !== taskId) throw new Error("invalid_outbox_payload");
      await env.TASK_QUEUE.send({ task_id: taskId });
      await env.DB.prepare(`
        UPDATE task_outbox SET status = 'dispatched', dispatched_at = ? WHERE id = ? AND status = 'pending'
      `).bind(new Date().toISOString(), row.id).run();
    } catch {
      // Leave it pending for the next scheduled attempt.
      await env.DB.prepare(`
        UPDATE task_outbox SET attempt_count = attempt_count + 1, last_error = 'queue_dispatch_failed'
        WHERE id = ? AND status = 'pending'
      `).bind(row.id).run().catch(() => undefined);
    }
  }
}

async function handleFetch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const headers = corsHeaders(request, env);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers });
  }

  if (request.method === "GET" && url.pathname === "/health") {
    const response = await health(env);
    return new Response(response.body, { status: response.status, headers: { ...Object.fromEntries(response.headers), ...headers } });
  }

  if (request.method === "GET" && url.pathname === "/api/ai/status") {
    const response = getAiStatus(request, env);
    return new Response(response.body, { status: response.status, headers: { ...Object.fromEntries(response.headers), ...headers } });
  }

  if (request.method === "GET" && url.pathname === "/api/ai/budget") {
    const response = await getAiBudget(request, env);
    return new Response(response.body, { status: response.status, headers: { ...Object.fromEntries(response.headers), ...headers } });
  }

  if (request.method === "POST" && url.pathname === "/api/ai/images") {
    const response = await generateAiImage(request, env);
    return new Response(response.body, { status: response.status, headers: { ...Object.fromEntries(response.headers), ...headers } });
  }

  if (request.method === "GET" && url.pathname === "/api/media/status") {
    const response = getMediaStatus(request, env);
    return new Response(response.body, { status: response.status, headers: { ...Object.fromEntries(response.headers), ...headers } });
  }

  if (request.method === "POST" && url.pathname === "/api/media/upload") {
    const response = await uploadMedia(request, env);
    return new Response(response.body, { status: response.status, headers: { ...Object.fromEntries(response.headers), ...headers } });
  }

  if (request.method === "POST" && url.pathname === "/api/media/register-render") {
    const response = await registerRenderedMedia(request, env);
    return new Response(response.body, { status: response.status, headers: { ...Object.fromEntries(response.headers), ...headers } });
  }

  if (request.method === "POST" && url.pathname === "/api/tasks") {
    const response = await createTask(request, env);
    return new Response(response.body, { status: response.status, headers: { ...Object.fromEntries(response.headers), ...headers } });
  }

  const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(url.pathname);
  if (request.method === "GET" && taskMatch) {
    const response = await getTask(request, env, taskMatch[1]);
    return new Response(response.body, { status: response.status, headers: { ...Object.fromEntries(response.headers), ...headers } });
  }

  return json({ error: "not_found" }, 404, headers);
}

async function handleQueue(batch: QueueBatch<TaskMessage>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    const taskId = isRecord(message.body) && typeof message.body.task_id === "string"
      ? parseTaskId(message.body.task_id)
      : null;

    if (!taskId) {
      message.ack();
      continue;
    }

    try {
      const now = new Date();
      const nowIso = now.toISOString();
      const leaseExpiry = new Date(now.getTime() + LEASE_SECONDS * 1_000).toISOString();
      if (batch.queue === "tcf-tasks-dlq") {
        await env.DB.batch([
          env.DB.prepare(`
            UPDATE task_runs
            SET status = 'failed', error_code = 'queue_retries_exhausted',
                error_message = 'Message moved to dead-letter queue',
                lease_owner = NULL, lease_expires_at = NULL,
                updated_at = ?, completed_at = ?
            WHERE id = ? AND status NOT IN ('succeeded', 'failed', 'cancelled')
          `).bind(nowIso, nowIso, taskId),
          env.DB.prepare(`
            INSERT INTO task_events (task_id, event_type, details_json, created_at)
            SELECT id, 'task.dead_lettered', '{}', ? FROM task_runs WHERE id = ?
          `).bind(nowIso, taskId),
        ]);
        message.ack();
        continue;
      }

      const claim = await env.DB.prepare(`
        UPDATE task_runs
        SET status = 'running', attempt_count = attempt_count + 1,
            lease_owner = 'cloudflare-queue', lease_expires_at = ?,
            started_at = COALESCE(started_at, ?), updated_at = ?
        WHERE id = ? AND (
          status = 'queued' OR
          (status IN ('leased', 'running') AND lease_expires_at < ?)
        ) AND attempt_count < max_attempts
        RETURNING id, task_type, attempt_count
      `).bind(leaseExpiry, nowIso, nowIso, taskId, nowIso).first<{
        id: string;
        task_type: string;
        attempt_count: number;
      }>();

      if (!claim) {
        const current = await env.DB.prepare(`
          SELECT status, lease_expires_at, attempt_count, max_attempts
          FROM task_runs WHERE id = ? LIMIT 1
        `).bind(taskId).first<{
          status: string;
          lease_expires_at: string | null;
          attempt_count: number;
          max_attempts: number;
        }>();

        if (!current || ["succeeded", "failed", "cancelled"].includes(current.status)) {
          message.ack();
          continue;
        }

        const leaseStillActive = current.lease_expires_at !== null && current.lease_expires_at > nowIso;
        if (leaseStillActive) {
          const remainingSeconds = Math.max(5, Math.ceil((Date.parse(current.lease_expires_at!) - now.getTime()) / 1_000));
          message.retry({ delaySeconds: Math.min(remainingSeconds, 300) });
          continue;
        }

        if (current.attempt_count >= current.max_attempts) {
          await env.DB.prepare(`
            UPDATE task_runs
            SET status = 'failed', error_code = 'max_attempts_exceeded',
                error_message = 'Task exhausted its configured attempts',
                lease_owner = NULL, lease_expires_at = NULL,
                updated_at = ?, completed_at = ?
            WHERE id = ? AND status NOT IN ('succeeded', 'failed', 'cancelled')
          `).bind(nowIso, nowIso, taskId).run();
          message.ack();
          continue;
        }

        // Another consumer may have claimed it between the UPDATE and SELECT.
        message.retry({ delaySeconds: 10 });
        continue;
      }

      if (claim.task_type !== "system.ping") {
        await env.DB.prepare(`
          UPDATE task_runs
          SET status = 'failed', error_code = 'unsupported_task_type',
              error_message = 'No worker handler registered',
              lease_owner = NULL, lease_expires_at = NULL,
              updated_at = ?, completed_at = ?
          WHERE id = ? AND status = 'running'
        `).bind(nowIso, nowIso, taskId).run();
        message.ack();
        continue;
      }

      const completedAt = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare(`
          UPDATE task_runs SET status = 'succeeded', result_json = ?,
            lease_owner = NULL, lease_expires_at = NULL,
            updated_at = ?, completed_at = ?
          WHERE id = ? AND status = 'running'
        `).bind(JSON.stringify({ pong: true, worker: "cloudflare-queue" }), completedAt, completedAt, taskId),
        env.DB.prepare(`
          INSERT INTO task_events (task_id, event_type, details_json, created_at)
          VALUES (?, 'task.succeeded', ?, ?)
        `).bind(taskId, JSON.stringify({ attempt: claim.attempt_count }), completedAt),
      ]);
      message.ack();
    } catch {
      message.retry({ delaySeconds: 30 });
    }
  }
}

const worker = {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleFetch(request, env);
  },

  async queue(batch: QueueBatch<TaskMessage>, env: Env): Promise<void> {
    await handleQueue(batch, env);
  },

  async scheduled(_controller: unknown, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(dispatchOutbox(env));
  },
};

export default worker;

export const __test__ = { handleFetch, handleQueue, dispatchOutbox, authorized, getAiStatus, getAiBudget, getMediaStatus, uploadMedia, generateAiImage };
