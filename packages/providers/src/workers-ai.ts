export const FLUX_SCHNELL_MODEL_ID = "@cf/black-forest-labs/flux-1-schnell";
export const FLUX_SCHNELL_STEPS = 4;

// Cloudflare Free provides 10,000 Neurons/day. This project deliberately caps
// itself at 2,500 reserved Neurons/day, leaving an account-level buffer.
// 120 Neurons/image is an intentionally padded reservation, not a fixed price:
// FLUX billing varies with 512x512 tile count and diffusion steps. Recalibrate
// only from observed usage; never interpret this estimate as a billing quote.
export const PROJECT_DAILY_NEURON_CAP = 2_500;
export const RESERVED_NEURONS_PER_IMAGE = 120;
export const MAX_RESERVED_IMAGE_CALLS_PER_DAY = Math.floor(
  PROJECT_DAILY_NEURON_CAP / RESERVED_NEURONS_PER_IMAGE,
);

export interface WorkersAiBinding {
  run(model: string, input: { prompt: string; steps: number }): Promise<unknown>;
}

export interface WorkersAiBudgetSnapshot {
  usedNeurons: number;
  reservedNeurons: number;
  dailyLimitNeurons?: number;
}

export interface GenerateFluxImageOptions {
  enabled: boolean;
  ai: WorkersAiBinding;
  prompt: string;
  budget: WorkersAiBudgetSnapshot;
  reserveBudget: (neurons: number) => Promise<boolean>;
}

export type WorkersAiErrorCode =
  | "GENERATION_DISABLED"
  | "INVALID_PROMPT"
  | "DAILY_FREE_QUOTA_EXHAUSTED"
  | "PROVIDER_ERROR"
  | "INVALID_PROVIDER_RESPONSE";

export class WorkersAiProviderError extends Error {
  readonly code: WorkersAiErrorCode;

  constructor(code: WorkersAiErrorCode, message: string) {
    super(message);
    this.name = "WorkersAiProviderError";
    this.code = code;
  }
}

export function canReserveFluxImage(budget: WorkersAiBudgetSnapshot): boolean {
  const limit = Math.min(
    budget.dailyLimitNeurons ?? PROJECT_DAILY_NEURON_CAP,
    PROJECT_DAILY_NEURON_CAP,
  );
  if (!Number.isFinite(budget.usedNeurons) || !Number.isFinite(budget.reservedNeurons)) {
    return false;
  }
  if (budget.usedNeurons < 0 || budget.reservedNeurons < 0) return false;
  return budget.usedNeurons + budget.reservedNeurons + RESERVED_NEURONS_PER_IMAGE <= limit;
}

export async function generateFluxImage(
  options: GenerateFluxImageOptions,
): Promise<{ model: string; imageBase64: string; reservedNeurons: number }> {
  if (!options.enabled) {
    throw new WorkersAiProviderError(
      "GENERATION_DISABLED",
      "Workers AI generation is disabled until the account free-plan and quota settings are verified",
    );
  }

  const prompt = options.prompt.trim();
  if (!prompt || prompt.length > 2_048) {
    throw new WorkersAiProviderError(
      "INVALID_PROMPT",
      "Prompt must contain 1 to 2048 characters",
    );
  }

  if (!canReserveFluxImage(options.budget)) {
    throw new WorkersAiProviderError(
      "DAILY_FREE_QUOTA_EXHAUSTED",
      "The project's daily Workers AI free-quota reservation limit has been reached",
    );
  }

  const reserved = await options.reserveBudget(RESERVED_NEURONS_PER_IMAGE);
  if (!reserved) {
    throw new WorkersAiProviderError(
      "DAILY_FREE_QUOTA_EXHAUSTED",
      "The atomic daily Workers AI budget reservation was rejected",
    );
  }

  let response: unknown;
  try {
    response = await options.ai.run(FLUX_SCHNELL_MODEL_ID, {
      prompt,
      steps: FLUX_SCHNELL_STEPS,
    });
  } catch {
    // Keep the reservation on ambiguous provider errors. Refunding an unknown
    // outcome could allow concurrent calls to overspend the daily free cap.
    throw new WorkersAiProviderError("PROVIDER_ERROR", "Workers AI image generation failed");
  }

  if (
    !response ||
    typeof response !== "object" ||
    typeof (response as Record<string, unknown>).image !== "string" ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test((response as Record<string, unknown>).image as string)
  ) {
    throw new WorkersAiProviderError(
      "INVALID_PROVIDER_RESPONSE",
      "Workers AI returned an invalid image payload",
    );
  }

  return {
    model: FLUX_SCHNELL_MODEL_ID,
    imageBase64: (response as Record<string, string>).image,
    reservedNeurons: RESERVED_NEURONS_PER_IMAGE,
  };
}
