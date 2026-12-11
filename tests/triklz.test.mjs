import test from "node:test";
import assert from "node:assert/strict";
import {
  listTriklzModels,
  TriklzProviderError,
} from "../packages/providers/src/triklz.ts";

const baseOptions = {
  baseUrl: "https://triklz27.ru/v1",
  apiKey: "test-secret-that-must-not-leak",
};

test("lists model IDs from an OpenAI-compatible data array", async () => {
  let requestedUrl = "";
  let authorization = "";

  const models = await listTriklzModels({
    ...baseOptions,
    fetchImpl: async (url, init) => {
      requestedUrl = String(url);
      authorization = new Headers(init?.headers).get("authorization") ?? "";
      return Response.json({ data: [{ id: "text-model-a" }, { id: "vision-model-b" }] });
    },
  });

  assert.equal(requestedUrl, "https://triklz27.ru/v1/models");
  assert.equal(authorization, `Bearer ${baseOptions.apiKey}`);
  assert.deepEqual(models.map((model) => model.id), ["text-model-a", "vision-model-b"]);
});

test("normalizes the observed exhausted-token response without leaking the key", async () => {
  await assert.rejects(
    () => listTriklzModels({
      ...baseOptions,
      fetchImpl: async () => Response.json({
        error: {
          message: "API key token allowance exhausted",
          type: "insufficient_balance_error",
          code: "api_key_token_limit_exceeded",
        },
      }, { status: 402 }),
    }),
    (error) => {
      assert.ok(error instanceof TriklzProviderError);
      assert.equal(error.code, "TOKEN_ALLOWANCE_EXHAUSTED");
      assert.equal(error.httpStatus, 402);
      assert.equal(error.retryable, false);
      assert.equal(error.message.includes(baseOptions.apiKey), false);
      return true;
    },
  );
});

test("does not retry rate limits automatically", async () => {
  let calls = 0;
  await assert.rejects(
    () => listTriklzModels({
      ...baseOptions,
      fetchImpl: async () => {
        calls += 1;
        return Response.json({ error: { code: "rate_limit" } }, { status: 429 });
      },
    }),
    (error) => {
      assert.equal(error.code, "RATE_LIMITED");
      assert.equal(error.retryable, true);
      return true;
    },
  );
  assert.equal(calls, 1);
});

test("rejects insecure non-local provider URLs", async () => {
  await assert.rejects(
    () => listTriklzModels({
      ...baseOptions,
      baseUrl: "http://api.example.com/v1",
      fetchImpl: async () => Response.json({ data: [] }),
    }),
    (error) => error.code === "CONFIGURATION_ERROR",
  );
});
