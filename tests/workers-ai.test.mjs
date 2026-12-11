import test from "node:test";
import assert from "node:assert/strict";
import {
  FLUX_SCHNELL_MODEL_ID,
  MAX_RESERVED_IMAGE_CALLS_PER_DAY,
  PROJECT_DAILY_NEURON_CAP,
  RESERVED_NEURONS_PER_IMAGE,
  WorkersAiProviderError,
  canReserveFluxImage,
  generateFluxImage,
} from "../packages/providers/src/workers-ai.ts";

const budget = { usedNeurons: 0, reservedNeurons: 0 };

test("free image budget stays below the documented daily free allocation", () => {
  assert.equal(PROJECT_DAILY_NEURON_CAP, 2500);
  assert.equal(MAX_RESERVED_IMAGE_CALLS_PER_DAY, 20);
  assert.ok(RESERVED_NEURONS_PER_IMAGE * MAX_RESERVED_IMAGE_CALLS_PER_DAY <= PROJECT_DAILY_NEURON_CAP);
  assert.equal(canReserveFluxImage({ usedNeurons: 2380, reservedNeurons: 0 }), true);
  assert.equal(canReserveFluxImage({ usedNeurons: 2381, reservedNeurons: 0 }), false);
});

test("disabled generation fails closed without contacting the model", async () => {
  let calls = 0;
  await assert.rejects(
    () => generateFluxImage({
      enabled: false,
      ai: { async run() { calls += 1; return { image: "aGVsbG8=" }; } },
      prompt: "A cute fictional kitten",
      budget,
      async reserveBudget() { return true; },
    }),
    (error) => error instanceof WorkersAiProviderError && error.code === "GENERATION_DISABLED",
  );
  assert.equal(calls, 0);
});

test("rejects invalid prompts before reserving quota", async () => {
  let reservations = 0;
  await assert.rejects(
    () => generateFluxImage({
      enabled: true,
      ai: { async run() { return { image: "aGVsbG8=" }; } },
      prompt: " ",
      budget,
      async reserveBudget() { reservations += 1; return true; },
    }),
    (error) => error.code === "INVALID_PROMPT",
  );
  assert.equal(reservations, 0);
});

test("reserves quota before calling the exact FLUX model and returns its image", async () => {
  const calls = [];
  let reserved = 0;
  const result = await generateFluxImage({
    enabled: true,
    ai: { async run(model, input) { calls.push({ model, input }); return { image: "aGVsbG8=" }; } },
    prompt: "A small orange kitten standing beside a glowing fantasy door",
    budget,
    async reserveBudget(amount) { reserved = amount; return true; },
  });
  assert.equal(reserved, RESERVED_NEURONS_PER_IMAGE);
  assert.deepEqual(calls, [{ model: FLUX_SCHNELL_MODEL_ID, input: { prompt: "A small orange kitten standing beside a glowing fantasy door", steps: 4 } }]);
  assert.equal(result.imageBase64, "aGVsbG8=");
});

test("does not call the model when the atomic budget reservation fails", async () => {
  let calls = 0;
  await assert.rejects(
    () => generateFluxImage({
      enabled: true,
      ai: { async run() { calls += 1; return { image: "aGVsbG8=" }; } },
      prompt: "A cute kitten",
      budget,
      async reserveBudget() { return false; },
    }),
    (error) => error.code === "DAILY_FREE_QUOTA_EXHAUSTED",
  );
  assert.equal(calls, 0);
});

test("does not refund a reservation after an ambiguous provider error", async () => {
  let reserved = 0;
  await assert.rejects(
    () => generateFluxImage({
      enabled: true,
      ai: { async run() { throw new Error("upstream timeout"); } },
      prompt: "A cute kitten",
      budget,
      async reserveBudget(amount) { reserved = amount; return true; },
    }),
    (error) => error.code === "PROVIDER_ERROR",
  );
  assert.equal(reserved, RESERVED_NEURONS_PER_IMAGE);
});

test("rejects invalid base64 image response", async () => {
  await assert.rejects(
    () => generateFluxImage({
      enabled: true,
      ai: { async run() { return { image: "<not-an-image>" }; } },
      prompt: "A cute kitten",
      budget,
      async reserveBudget() { return true; },
    }),
    (error) => error.code === "INVALID_PROVIDER_RESPONSE",
  );
});
