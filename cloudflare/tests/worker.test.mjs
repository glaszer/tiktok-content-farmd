import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";

function createEnv({
  insertChanges = 1,
  queueFails = false,
  claimResult = {
    id: "550e8400-e29b-41d4-a716-446655440000",
    task_type: "system.ping",
    attempt_count: 1,
  },
  currentTask = null,
} = {}) {
  const calls = { batch: 0, run: 0, first: 0, all: 0, sent: [] };
  const env = {
    ADMIN_TOKEN: "unit-test-admin-token",
    ALLOWED_ORIGIN: "http://localhost:5173",
    TASK_QUEUE: {
      async send(message) {
        if (queueFails) throw new Error("queue unavailable");
        calls.sent.push(message);
      },
    },
    DB: {
      prepare(sql) {
        return {
          sql,
          bind(...values) {
            this.values = values;
            return this;
          },
          async first() {
            calls.first += 1;
            if (this.sql.includes("SELECT 1 AS ok")) return { ok: 1 };
            if (this.sql.includes("FROM task_runs WHERE idempotency_key")) {
              return {
                id: "550e8400-e29b-41d4-a716-446655440000",
                task_type: "system.ping",
                niche: null,
                status: "queued",
                created_at: "2026-12-11T00:00:00.000Z",
                updated_at: "2026-12-11T00:00:00.000Z",
              };
            }
            if (this.sql.includes("RETURNING id, task_type, attempt_count")) {
              return claimResult;
            }
            if (this.sql.includes("SELECT status, lease_expires_at, attempt_count, max_attempts")) {
              return currentTask;
            }
            return null;
          },
          async run() {
            calls.run += 1;
            return { success: true, meta: { changes: 1 } };
          },
          async all() {
            calls.all += 1;
            return { success: true, results: [] };
          },
        };
      },
      async batch() {
        calls.batch += 1;
        return [{ success: true, meta: { changes: insertChanges } }, { success: true, meta: { changes: insertChanges } }];
      },
    },
  };
  return { env, calls };
}

test("health endpoint checks D1 without exposing account details", async () => {
  const { env } = createEnv();
  const response = await worker.fetch(new Request("https://tcf.example/health"), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    service: "tiktok-content-farm",
    database: "ok",
  });
});

test("AI status is protected and does not enable generation by default", async () => {
  const { env } = createEnv();
  env.AI = { async run() { throw new Error("AI must not be called by status endpoint"); } };
  env.WORKERS_AI_ENABLED = "false";
  env.WORKERS_AI_DAILY_NEURON_LIMIT = "2500";

  const denied = await worker.fetch(new Request("https://tcf.example/api/ai/status"), env);
  assert.equal(denied.status, 401);

  const response = await worker.fetch(new Request("https://tcf.example/api/ai/status", {
    headers: { Authorization: "Bearer unit-test-admin-token" },
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.provider, "cloudflare-workers-ai");
  assert.equal(body.model, "@cf/black-forest-labs/flux-1-schnell");
  assert.equal(body.binding_configured, true);
  assert.equal(body.generation_enabled, false);
  assert.equal(body.daily_project_neuron_limit, 2500);
  assert.equal(body.maximum_reserved_image_calls_per_day, 20);
  assert.equal(body.automatic_paid_fallback, false);
});

test("AI status clamps configured neuron limit to the project hard cap", async () => {
  const { env } = createEnv();
  env.WORKERS_AI_DAILY_NEURON_LIMIT = "90000";
  const response = await worker.fetch(new Request("https://tcf.example/api/ai/status", {
    headers: { Authorization: "Bearer unit-test-admin-token" },
  }), env);
  const body = await response.json();
  assert.equal(body.daily_project_neuron_limit, 2500);
});

test("AI budget endpoint is protected and reports an empty daily ledger safely", async () => {
  const { env } = createEnv();
  env.WORKERS_AI_ENABLED = "false";
  const denied = await worker.fetch(new Request("https://tcf.example/api/ai/budget"), env);
  assert.equal(denied.status, 401);

  const response = await worker.fetch(new Request("https://tcf.example/api/ai/budget", {
    headers: { Authorization: "Bearer unit-test-admin-token" },
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.used_neurons, 0);
  assert.equal(body.reserved_neurons, 0);
  assert.equal(body.daily_project_neuron_limit, 2500);
  assert.equal(body.remaining_neurons, 2500);
  assert.equal(body.generation_enabled, false);
});

test("FLUX image endpoint stays disabled by default and never calls the provider", async () => {
  const { env } = createEnv();
  let inferenceCalls = 0;
  let budgetBatches = 0;
  env.AI = { async run() { inferenceCalls += 1; return { image: "AQID" }; } };
  env.MEDIA_BUCKET = { async put() { throw new Error("must not write while disabled"); }, async delete() {} };
  env.DB.batch = async () => { budgetBatches += 1; return []; };

  const response = await worker.fetch(new Request("https://tcf.example/api/ai/images", {
    method: "POST",
    headers: {
      Authorization: "Bearer unit-test-admin-token",
      "Content-Type": "application/json",
      "Idempotency-Key": "flux-disabled-01",
    },
    body: JSON.stringify({ niche: "animals", prompt: "A small kitten" }),
  }), env);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "generation_disabled" });
  assert.equal(inferenceCalls, 0);
  assert.equal(budgetBatches, 0);
});

test("FLUX endpoint saves a generated PNG to private R2 and registers it in D1", async () => {
  const { env } = createEnv();
  const imageBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const imageBase64 = Buffer.from(imageBytes).toString("base64");
  const stored = [];
  const statements = [];
  let inferenceCalls = 0;
  let batchCalls = 0;
  env.WORKERS_AI_ENABLED = "true";
  env.AI = {
    async run(model, input) {
      inferenceCalls += 1;
      assert.equal(model, "@cf/black-forest-labs/flux-1-schnell");
      assert.equal(input.steps, 4);
      assert.equal(input.prompt, "A small kitten in a garden");
      return { image: imageBase64 };
    },
  };
  env.MEDIA_BUCKET = {
    async put(key, value, options) { stored.push({ key, bytes: new Uint8Array(value), options }); },
    async delete(key) { stored.splice(stored.findIndex((item) => item.key === key), 1); },
  };
  env.DB.prepare = (sql) => {
    const statement = {
      sql,
      values: [],
      bind(...values) { this.values = values; return this; },
      async first() { return null; },
      async run() { return { success: true, meta: { changes: 1 } }; },
      async all() { return { success: true, results: [] }; },
    };
    statements.push(statement);
    return statement;
  };
  env.DB.batch = async (batchStatements) => {
    batchCalls += 1;
    return batchStatements.map(() => ({ success: true, meta: { changes: 1 } }));
  };

  const response = await worker.fetch(new Request("https://tcf.example/api/ai/images", {
    method: "POST",
    headers: {
      Authorization: "Bearer unit-test-admin-token",
      "Content-Type": "application/json",
      "Idempotency-Key": "flux-image-test-01",
    },
    body: JSON.stringify({ niche: "animals", prompt: "A small kitten in a garden" }),
  }), env);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.asset.asset_kind, "image");
  assert.equal(body.asset.mime_type, "image/png");
  assert.equal(body.asset.size_bytes, imageBytes.length);
  assert.equal(body.reserved_neurons, 120);
  assert.equal(body.reused, false);
  assert.equal(inferenceCalls, 1);
  assert.equal(batchCalls, 2);
  assert.equal(stored.length, 1);
  assert.match(stored[0].key, /^generated\/animals\/[0-9a-f-]{36}\.png$/);
  assert.equal(stored[0].options.httpMetadata.contentType, "image/png");
  assert.deepEqual([...stored[0].bytes], [...imageBytes]);
  const insert = statements.find((item) => item.sql.includes("INSERT INTO media_assets"));
  assert.ok(insert);
  assert.equal(insert.values[6], "flux:flux-image-test-01");
});

test("FLUX endpoint refuses a rejected budget reservation before inference", async () => {
  const { env } = createEnv();
  let inferenceCalls = 0;
  env.WORKERS_AI_ENABLED = "true";
  env.AI = { async run() { inferenceCalls += 1; return { image: "AQID" }; } };
  env.MEDIA_BUCKET = { async put() {}, async delete() {} };
  env.DB.prepare = () => ({ bind() { return this; }, async first() { return null; } });
  env.DB.batch = async (batchStatements) => batchStatements.map((_, index) => ({
    success: true,
    meta: { changes: index === 2 ? 0 : 1 },
  }));

  const response = await worker.fetch(new Request("https://tcf.example/api/ai/images", {
    method: "POST",
    headers: {
      Authorization: "Bearer unit-test-admin-token",
      "Content-Type": "application/json",
      "Idempotency-Key": "flux-budget-test-01",
    },
    body: JSON.stringify({ niche: "girls", prompt: "A tasteful fashion editorial portrait" }),
  }), env);
  assert.equal(response.status, 429);
  assert.deepEqual(await response.json(), { error: "daily_ai_budget_exhausted" });
  assert.equal(inferenceCalls, 0);
});

test("FLUX endpoint requires manual reconciliation for an existing reservation", async () => {
  const { env } = createEnv();
  let inferenceCalls = 0;
  env.WORKERS_AI_ENABLED = "true";
  env.AI = { async run() { inferenceCalls += 1; return { image: "AQID" }; } };
  env.MEDIA_BUCKET = { async put() {}, async delete() {} };
  env.DB.prepare = (sql) => ({
    bind() { return this; },
    async first() {
      if (sql.includes("FROM ai_generation_reservations")) return { id: "prior-reservation", status: "unknown" };
      return null;
    },
  });

  const response = await worker.fetch(new Request("https://tcf.example/api/ai/images", {
    method: "POST",
    headers: {
      Authorization: "Bearer unit-test-admin-token",
      "Content-Type": "application/json",
      "Idempotency-Key": "flux-unknown-test-01",
    },
    body: JSON.stringify({ niche: "animals", prompt: "A small kitten" }),
  }), env);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "generation_already_started_reconciliation_required" });
  assert.equal(inferenceCalls, 0);
});

test("media status is protected and confirms the private R2 upload binding", async () => {
  const { env } = createEnv();
  env.MEDIA_BUCKET = {
    async head() { throw new Error("status must not access bucket objects"); },
    async put() { throw new Error("status must not write objects"); },
    async delete() { throw new Error("status must not delete objects"); },
  };
  const denied = await worker.fetch(new Request("https://tcf.example/api/media/status"), env);
  assert.equal(denied.status, 401);

  const response = await worker.fetch(new Request("https://tcf.example/api/media/status", {
    headers: { Authorization: "Bearer unit-test-admin-token" },
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    provider: "cloudflare-r2",
    bucket_binding_configured: true,
    bucket_name: "tiktok-content-farm-media",
    media_upload_enabled: true,
    public_access_enabled: false,
  });
});

test("media upload stores a bounded image in R2 and records its checksum in D1", async () => {
  const { env } = createEnv();
  const stored = [];
  env.MEDIA_BUCKET = {
    async head() { return null; },
    async put(key, value, options) { stored.push({ key, bytes: new Uint8Array(value), options }); },
    async delete() {},
  };
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const denied = await worker.fetch(new Request("https://tcf.example/api/media/upload", {
    method: "POST", headers: { "Content-Type": "image/png" }, body: bytes,
  }), env);
  assert.equal(denied.status, 401);

  const response = await worker.fetch(new Request("https://tcf.example/api/media/upload", {
    method: "POST",
    headers: {
      Authorization: "Bearer unit-test-admin-token",
      "Content-Type": "image/png",
      "X-Media-Niche": "animals",
      "Idempotency-Key": "test-image-0001",
    },
    body: bytes,
  }), env);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.asset.asset_kind, "image");
  assert.equal(body.asset.mime_type, "image/png");
  assert.equal(body.asset.size_bytes, bytes.byteLength);
  assert.match(body.asset.sha256, /^[a-f0-9]{64}$/);
  assert.match(body.asset.object_key, /^assets\/animals\/[0-9a-f-]{36}\.png$/);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].options.httpMetadata.contentType, "image/png");
  assert.deepEqual([...stored[0].bytes], [...bytes]);
});

test("media upload rejects unsupported content types before reading or writing", async () => {
  const { env } = createEnv();
  let writes = 0;
  env.MEDIA_BUCKET = { async head() { return null; }, async put() { writes += 1; }, async delete() {} };
  const response = await worker.fetch(new Request("https://tcf.example/api/media/upload", {
    method: "POST",
    headers: { Authorization: "Bearer unit-test-admin-token", "Content-Type": "application/x-msdownload" },
    body: "not an allowed media type",
  }), env);
  assert.equal(response.status, 415);
  assert.equal(writes, 0);
});

test("media upload returns an existing asset for a repeated idempotency key", async () => {
  const { env } = createEnv();
  let writes = 0;
  env.MEDIA_BUCKET = { async head() { return null; }, async put() { writes += 1; }, async delete() {} };
  const existing = {
    id: "asset-existing",
    niche: "animals",
    asset_kind: "image",
    bucket: "tiktok-content-farm-media",
    object_key: "assets/animals/repeat-key.png",
    mime_type: "image/png",
    size_bytes: 12,
    sha256: "a".repeat(64),
    created_at: "2026-12-11T00:00:00.000Z",
  };
  env.DB.prepare = (sql) => ({
    sql,
    bind() { return this; },
    async first() { return sql.includes("FROM media_assets") ? existing : null; },
    async run() { return { success: true, meta: { changes: 1 } }; },
    async all() { return { success: true, results: [] }; },
  });
  const response = await worker.fetch(new Request("https://tcf.example/api/media/upload", {
    method: "POST",
    headers: {
      Authorization: "Bearer unit-test-admin-token",
      "Content-Type": "image/png",
      "X-Media-Niche": "animals",
      "Idempotency-Key": "repeat-key",
    },
    body: new Uint8Array([1, 2, 3]),
  }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).reused, true);
  assert.equal(writes, 0);
});

test("concurrent media uploads with one idempotency key keep only the D1 winner's R2 object", async () => {
  const { env } = createEnv();
  const objects = new Map();
  const deleted = [];
  let putCount = 0;
  let releasePuts;
  const bothPutsStarted = new Promise((resolve) => { releasePuts = resolve; });
  env.MEDIA_BUCKET = {
    async put(key, value) {
      objects.set(key, new Uint8Array(value));
      putCount += 1;
      if (putCount === 2) releasePuts();
      await bothPutsStarted;
    },
    async delete(key) { deleted.push(key); objects.delete(key); },
  };

  let winner = null;
  env.DB.prepare = (sql) => {
    let values = [];
    return {
      bind(...args) { values = args; return this; },
      async first() {
        if (!sql.includes("FROM media_assets")) return null;
        return winner?.idempotency_key === values[0] ? winner : null;
      },
      async run() {
        if (sql.includes("INSERT INTO media_assets")) {
          if (winner) throw new Error("unique idempotency key");
          winner = {
            id: values[0], niche: values[1], asset_kind: values[2], bucket: values[3],
            object_key: values[4], mime_type: values[5], size_bytes: values[6],
            sha256: values[7], idempotency_key: values[8], created_at: values[9],
          };
        }
        return { success: true, meta: { changes: 1 } };
      },
      async all() { return { success: true, results: [] }; },
    };
  };

  const makeRequest = (byte) => new Request("https://tcf.example/api/media/upload", {
    method: "POST",
    headers: {
      Authorization: "Bearer unit-test-admin-token",
      "Content-Type": "image/png",
      "Idempotency-Key": "parallel-upload-01",
    },
    body: new Uint8Array([byte, 2, 3]),
  });
  const responses = await Promise.all([
    worker.fetch(makeRequest(1), env),
    worker.fetch(makeRequest(9), env),
  ]);
  const statuses = responses.map((response) => response.status).sort();
  assert.deepEqual(statuses, [200, 201]);
  assert.equal(objects.size, 1);
  assert.equal(deleted.length, 1);
  assert.equal(objects.has(winner.object_key), true);
});

test("media upload rolls back the R2 object if D1 metadata persistence fails", async () => {
  const { env } = createEnv();
  const deleted = [];
  env.MEDIA_BUCKET = {
    async head() { return null; },
    async put() {},
    async delete(key) { deleted.push(key); },
  };
  env.DB.prepare = (sql) => ({
    sql,
    bind() { return this; },
    async first() { return null; },
    async run() { throw new Error("D1 unavailable"); },
    async all() { return { success: true, results: [] }; },
  });
  const response = await worker.fetch(new Request("https://tcf.example/api/media/upload", {
    method: "POST",
    headers: { Authorization: "Bearer unit-test-admin-token", "Content-Type": "image/webp", "Idempotency-Key": "rollback-test-01" },
    body: new Uint8Array([1, 2, 3, 4]),
  }), env);
  assert.equal(response.status, 503);
  assert.equal(deleted.length, 1);
  assert.match(deleted[0], /^assets\/shared\/[0-9a-f-]{36}\.webp$/);
});

test("render registration verifies the private R2 MP4 and persists a D1 media asset", async () => {
  const { env } = createEnv();
  const statements = [];
  let headCalls = 0;
  env.MEDIA_BUCKET = {
    async head(key) {
      headCalls += 1;
      assert.equal(key, "renders/animals/12345678-1.mp4");
      return { key, size: 24 * 1024 * 1024, etag: "render-etag", httpMetadata: { contentType: "video/mp4" } };
    },
    async delete() { throw new Error("successful registration must not delete the object"); },
  };
  env.DB.prepare = (sql) => {
    const statement = {
      sql,
      values: [],
      bind(...values) { this.values = values; return this; },
      async first() { return null; },
      async run() { return { success: true, meta: { changes: 1 } }; },
      async all() { return { success: true, results: [] }; },
    };
    statements.push(statement);
    return statement;
  };

  const response = await worker.fetch(new Request("https://tcf.example/api/media/register-render", {
    method: "POST",
    headers: {
      Authorization: "Bearer unit-test-admin-token",
      "Content-Type": "application/json",
      "Idempotency-Key": "render-12345678-1",
    },
    body: JSON.stringify({ object_key: "renders/animals/12345678-1.mp4", niche: "animals" }),
  }), env);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.asset.asset_kind, "video");
  assert.equal(body.asset.mime_type, "video/mp4");
  assert.equal(body.asset.size_bytes, 24 * 1024 * 1024);
  assert.equal(body.asset.object_key, "renders/animals/12345678-1.mp4");
  assert.equal(body.reused, false);
  assert.equal(headCalls, 1);
  const insert = statements.find((item) => item.sql.includes("INSERT INTO media_assets"));
  assert.ok(insert);
  assert.equal(insert.values[3], 24 * 1024 * 1024);
  assert.equal(insert.values[4], "render:render-12345678-1");
});

test("render registration rejects missing or non-MP4 R2 objects", async () => {
  const { env } = createEnv();
  let inserts = 0;
  env.MEDIA_BUCKET = {
    async head(key) {
      if (key.endsWith("missing01.mp4")) return null;
      return { key, size: 100, etag: "bad-type", httpMetadata: { contentType: "application/octet-stream" } };
    },
    async delete() {},
  };
  env.DB.prepare = (sql) => ({
    bind() { return this; },
    async first() { return null; },
    async run() { inserts += 1; return { success: true, meta: { changes: 1 } }; },
  });
  const send = (objectKey, id) => worker.fetch(new Request("https://tcf.example/api/media/register-render", {
    method: "POST",
    headers: {
      Authorization: "Bearer unit-test-admin-token",
      "Content-Type": "application/json",
      "Idempotency-Key": id,
    },
    body: JSON.stringify({ object_key: objectKey, niche: "animals" }),
  }), env);

  assert.equal((await send("renders/animals/missing01.mp4", "render-missing-01")).status, 404);
  assert.equal((await send("renders/animals/wrongtype.mp4", "render-wrongtype-01")).status, 415);
  assert.equal((await send("renders/animals/../escape.mp4", "render-path-escape-01")).status, 400);
  assert.equal(inserts, 0);
});

test("render registration never deletes an R2 object already owned by another asset", async () => {
  const { env } = createEnv();
  let deletes = 0;
  env.MEDIA_BUCKET = {
    async head(key) { return { key, size: 100, etag: "existing", httpMetadata: { contentType: "video/mp4" } }; },
    async delete() { deletes += 1; },
  };
  env.DB.prepare = (sql) => ({
    bind(...values) { this.values = values; return this; },
    async first() {
      if (sql.includes("WHERE bucket = 'tiktok-content-farm-media'")) return { id: "existing-asset" };
      return null;
    },
    async run() { throw new Error("insert must not happen"); },
  });
  const response = await worker.fetch(new Request("https://tcf.example/api/media/register-render", {
    method: "POST",
    headers: {
      Authorization: "Bearer unit-test-admin-token",
      "Content-Type": "application/json",
      "Idempotency-Key": "render-different-key-01",
    },
    body: JSON.stringify({ object_key: "renders/animals/12345678-1.mp4", niche: "animals" }),
  }), env);
  assert.equal(response.status, 409);
  assert.equal(deletes, 0);
});

test("render registration returns the prior D1 asset for an idempotent retry", async () => {
  const { env } = createEnv();
  const existing = {
    id: "render-asset-existing",
    niche: "animals",
    asset_kind: "video",
    bucket: "tiktok-content-farm-media",
    object_key: "renders/animals/12345678-1.mp4",
    mime_type: "video/mp4",
    size_bytes: 1024,
    sha256: null,
    created_at: "2026-12-11T00:00:00.000Z",
  };
  let headCalls = 0;
  env.MEDIA_BUCKET = {
    async head() { headCalls += 1; throw new Error("idempotent retry must not inspect R2 again"); },
    async delete() {},
  };
  env.DB.prepare = (sql) => ({
    bind() { return this; },
    async first() { return sql.includes("FROM media_assets WHERE idempotency_key") ? existing : null; },
  });
  const response = await worker.fetch(new Request("https://tcf.example/api/media/register-render", {
    method: "POST",
    headers: {
      Authorization: "Bearer unit-test-admin-token",
      "Content-Type": "application/json",
      "Idempotency-Key": "render-retry-123456",
    },
    body: JSON.stringify({ object_key: existing.object_key, niche: "animals" }),
  }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).reused, true);
  const conflict = await worker.fetch(new Request("https://tcf.example/api/media/register-render", {
    method: "POST",
    headers: {
      Authorization: "Bearer unit-test-admin-token",
      "Content-Type": "application/json",
      "Idempotency-Key": "render-retry-123456",
    },
    body: JSON.stringify({ object_key: "renders/animals/87654321-1.mp4", niche: "animals" }),
  }), env);
  assert.equal(conflict.status, 409);
  assert.equal(headCalls, 0);
});

test("task creation requires an admin bearer token", async () => {
  const { env, calls } = createEnv();
  const response = await worker.fetch(new Request("https://tcf.example/api/tasks", {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": "test.ping.001" },
    body: JSON.stringify({ type: "system.ping" }),
  }), env);
  assert.equal(response.status, 401);
  assert.equal(calls.batch, 0);
});

test("task creation persists an idempotent task and queues it", async () => {
  const { env, calls } = createEnv();
  const response = await worker.fetch(new Request("https://tcf.example/api/tasks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Authorization: "Bearer unit-test-admin-token",
      "Idempotency-Key": "test.ping.001",
      Origin: "http://localhost:5173",
    },
    body: JSON.stringify({ type: "system.ping", niche: "animals", payload: { source: "test" } }),
  }), env);
  assert.equal(response.status, 202);
  const body = await response.json();
  assert.equal(body.created, true);
  assert.equal(body.task.task_type, "system.ping");
  assert.equal(calls.batch, 1);
  assert.equal(calls.sent.length, 1);
});

test("queue dispatch outage leaves durable task accepted for cron recovery", async () => {
  const { env, calls } = createEnv({ queueFails: true });
  const response = await worker.fetch(new Request("https://tcf.example/api/tasks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Authorization: "Bearer unit-test-admin-token",
      "Idempotency-Key": "test.ping.002",
    },
    body: JSON.stringify({ type: "system.ping" }),
  }), env);
  assert.equal(response.status, 202);
  assert.equal(calls.batch, 1);
  assert.equal(calls.sent.length, 0);
});

test("queue worker completes a system ping and acknowledges message", async () => {
  const { env, calls } = createEnv();
  const state = { acked: false, retries: 0 };
  await worker.queue({
    queue: "tcf-tasks",
    messages: [{
      id: "message-1",
      body: { task_id: "550e8400-e29b-41d4-a716-446655440000" },
      ack() { state.acked = true; },
      retry() { state.retries += 1; },
    }],
  }, env);
  assert.equal(state.acked, true);
  assert.equal(state.retries, 0);
  assert.equal(calls.batch, 1);
});

test("queue worker retries a message while another valid lease is active", async () => {
  const lease = new Date(Date.now() + 45_000).toISOString();
  const { env } = createEnv({
    claimResult: null,
    currentTask: { status: "running", lease_expires_at: lease, attempt_count: 1, max_attempts: 2 },
  });
  const state = { acked: false, retries: 0, delay: 0 };
  await worker.queue({ queue: "tcf-tasks", messages: [{
    id: "message-active-lease",
    body: { task_id: "550e8400-e29b-41d4-a716-446655440000" },
    ack() { state.acked = true; },
    retry(options) { state.retries += 1; state.delay = options?.delaySeconds ?? 0; },
  }] }, env);
  assert.equal(state.acked, false);
  assert.equal(state.retries, 1);
  assert.ok(state.delay > 0);
});

test("queue worker marks a task failed when its attempt budget is exhausted", async () => {
  const { env } = createEnv({
    claimResult: null,
    currentTask: { status: "running", lease_expires_at: "2020-01-01T00:00:00.000Z", attempt_count: 2, max_attempts: 2 },
  });
  const state = { acked: false, retries: 0 };
  await worker.queue({ queue: "tcf-tasks", messages: [{
    id: "message-exhausted",
    body: { task_id: "550e8400-e29b-41d4-a716-446655440000" },
    ack() { state.acked = true; },
    retry() { state.retries += 1; },
  }] }, env);
  assert.equal(state.acked, true);
  assert.equal(state.retries, 0);
});

test("dead-letter queue marks non-terminal tasks as failed", async () => {
  const { env, calls } = createEnv();
  const state = { acked: false };
  await worker.queue({ queue: "tcf-tasks-dlq", messages: [{
    id: "message-dead-letter",
    body: { task_id: "550e8400-e29b-41d4-a716-446655440000" },
    ack() { state.acked = true; },
    retry() {},
  }] }, env);
  assert.equal(state.acked, true);
  assert.equal(calls.batch, 1);
});
