import test from "node:test";
import assert from "node:assert/strict";
import {
  createTriklzChatCompletion,
  TriklzProviderError,
} from "../packages/providers/src/triklz.ts";

const baseOptions = {
  baseUrl: "https://triklz27.ru/v1",
  apiKey: "test-secret-that-must-not-leak",
  enabled: true,
  async reserveUsage() { return true; },
};

const request = {
  model: "deepseek-v4.1-flash-1017",
  messages: [
    { role: "system", content: "Return concise JSON only." },
    { role: "user", content: "Write a short animal video hook." },
  ],
  maxOutputTokens: 256,
  temperature: 0.2,
};

test("disabled triklz inference fails closed before budget reservation or fetch", async () => {
  let reservations = 0;
  let calls = 0;
  await assert.rejects(
    () => createTriklzChatCompletion({
      ...baseOptions,
      enabled: false,
      async reserveUsage() { reservations += 1; return true; },
      fetchImpl: async () => { calls += 1; return Response.json({}); },
    }, request),
    (error) => error instanceof TriklzProviderError && error.code === "GENERATION_DISABLED",
  );
  assert.equal(reservations, 0);
  assert.equal(calls, 0);
});

test("chat completion reserves usage before one bounded OpenAI-compatible request", async () => {
  let requestedUrl = "";
  let authorization = "";
  let sentBody;
  let reservedUsage;
  const result = await createTriklzChatCompletion({
    ...baseOptions,
    async reserveUsage(usage) { reservedUsage = usage; return true; },
    fetchImpl: async (url, init) => {
      requestedUrl = String(url);
      authorization = new Headers(init?.headers).get("authorization") ?? "";
      sentBody = JSON.parse(init.body);
      return Response.json({
        id: "chatcmpl-test",
        model: request.model,
        choices: [{ message: { role: "assistant", content: "{\"hook\":\"The kitten found a secret door.\"}" } }],
        usage: { prompt_tokens: 31, completion_tokens: 14, total_tokens: 45 },
      });
    },
  }, request);

  assert.equal(requestedUrl, "https://triklz27.ru/v1/chat/completions");
  assert.equal(authorization, `Bearer ${baseOptions.apiKey}`);
  assert.deepEqual(reservedUsage, {
    model: request.model,
    maxOutputTokens: 256,
    inputCharacters: request.messages.reduce((total, message) => total + message.content.length, 0),
  });
  assert.deepEqual(sentBody, {
    model: request.model,
    messages: request.messages,
    max_tokens: 256,
    temperature: 0.2,
    stream: false,
  });
  assert.equal(result.content, "{\"hook\":\"The kitten found a secret door.\"}");
  assert.equal(result.totalTokens, 45);
});

test("budget rejection prevents any inference request", async () => {
  let calls = 0;
  await assert.rejects(
    () => createTriklzChatCompletion({
      ...baseOptions,
      async reserveUsage() { return false; },
      fetchImpl: async () => { calls += 1; return Response.json({}); },
    }, request),
    (error) => error.code === "BUDGET_RESERVATION_FAILED",
  );
  assert.equal(calls, 0);
});

test("invalid request limits fail before reserving usage", async () => {
  let reservations = 0;
  await assert.rejects(
    () => createTriklzChatCompletion({
      ...baseOptions,
      async reserveUsage() { reservations += 1; return true; },
    }, { ...request, maxOutputTokens: 20_000 }),
    (error) => error.code === "INVALID_REQUEST",
  );
  assert.equal(reservations, 0);
});

test("provider authentication and allowance errors never expose the API key", async () => {
  await assert.rejects(
    () => createTriklzChatCompletion({
      ...baseOptions,
      fetchImpl: async () => Response.json({ error: {
        message: `token rejected: ${baseOptions.apiKey}`,
        code: "api_key_token_limit_exceeded",
      } }, { status: 402 }),
    }, request),
    (error) => {
      assert.equal(error.code, "TOKEN_ALLOWANCE_EXHAUSTED");
      assert.equal(error.retryable, false);
      assert.equal(error.message.includes(baseOptions.apiKey), false);
      return true;
    },
  );
});

test("429 inference responses are not retried automatically", async () => {
  let calls = 0;
  await assert.rejects(
    () => createTriklzChatCompletion({
      ...baseOptions,
      fetchImpl: async () => {
        calls += 1;
        return Response.json({ error: { code: "rate_limit" } }, { status: 429 });
      },
    }, request),
    (error) => error.code === "RATE_LIMITED" && error.retryable === false,
  );
  assert.equal(calls, 1);
});

test("malformed provider responses fail without returning raw upstream payloads", async () => {
  await assert.rejects(
    () => createTriklzChatCompletion({
      ...baseOptions,
      fetchImpl: async () => Response.json({ internal: "do not leak" }),
    }, request),
    (error) => error.code === "INVALID_RESPONSE" && !error.message.includes("do not leak"),
  );
});
