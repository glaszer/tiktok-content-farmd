export interface TriklzProviderOptions {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface TriklzModel {
  id: string;
  raw: Record<string, unknown>;
}

export type TriklzErrorCode =
  | "CONFIGURATION_ERROR"
  | "TOKEN_ALLOWANCE_EXHAUSTED"
  | "AUTHENTICATION_FAILED"
  | "RATE_LIMITED"
  | "UPSTREAM_ERROR"
  | "NETWORK_ERROR"
  | "GENERATION_DISABLED"
  | "BUDGET_RESERVATION_FAILED"
  | "INVALID_REQUEST"
  | "INVALID_RESPONSE";

export class TriklzProviderError extends Error {
  readonly code: TriklzErrorCode;
  readonly httpStatus?: number;
  readonly retryable: boolean;

  constructor(
    code: TriklzErrorCode,
    message: string,
    options: { httpStatus?: number; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = "TriklzProviderError";
    this.code = code;
    this.httpStatus = options.httpStatus;
    this.retryable = options.retryable ?? false;
  }
}

function modelsEndpoint(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, "");
  if (!normalized) {
    throw new TriklzProviderError(
      "CONFIGURATION_ERROR",
      "triklz base URL is missing",
    );
  }

  let url: URL;
  try {
    url = new URL(`${normalized}/models`);
  } catch {
    throw new TriklzProviderError(
      "CONFIGURATION_ERROR",
      "triklz base URL is invalid",
    );
  }

  if (url.protocol !== "https:" && url.hostname !== "localhost") {
    throw new TriklzProviderError(
      "CONFIGURATION_ERROR",
      "triklz base URL must use HTTPS",
    );
  }

  return url.toString();
}

function parseErrorCode(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const error = (payload as Record<string, unknown>).error;
  if (!error || typeof error !== "object") return undefined;
  const code = (error as Record<string, unknown>).code;
  return typeof code === "string" ? code : undefined;
}

function parseModels(payload: unknown): TriklzModel[] {
  if (!payload || typeof payload !== "object") {
    throw new TriklzProviderError(
      "INVALID_RESPONSE",
      "triklz returned a non-object model catalog",
    );
  }

  const body = payload as Record<string, unknown>;
  const items = Array.isArray(body.data)
    ? body.data
    : Array.isArray(body.models)
      ? body.models
      : undefined;

  if (!items) {
    throw new TriklzProviderError(
      "INVALID_RESPONSE",
      "triklz model catalog has no data/models array",
    );
  }

  return items.flatMap((item): TriklzModel[] => {
    if (!item || typeof item !== "object") return [];
    const raw = item as Record<string, unknown>;
    const id = typeof raw.id === "string"
      ? raw.id
      : typeof raw.name === "string"
        ? raw.name
        : undefined;
    return id ? [{ id, raw }] : [];
  });
}

/**
 * Read-only model discovery for the OpenAI-compatible triklz gateway.
 * This function never sends generation requests and never logs credentials.
 */
export async function listTriklzModels(
  options: TriklzProviderOptions,
): Promise<TriklzModel[]> {
  if (!options.apiKey.trim()) {
    throw new TriklzProviderError(
      "CONFIGURATION_ERROR",
      "triklz API key is missing",
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const endpoint = modelsEndpoint(options.baseUrl);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  let payload: unknown;
  try {
    response = await fetchImpl(endpoint, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        Accept: "application/json",
      },
      signal: controller.signal,
    });
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
  } catch {
    throw new TriklzProviderError(
      "NETWORK_ERROR",
      "Could not reach the triklz model catalog",
      { retryable: true },
    );
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const upstreamCode = parseErrorCode(payload);

    if (
      response.status === 402 ||
      upstreamCode === "api_key_token_limit_exceeded"
    ) {
      throw new TriklzProviderError(
        "TOKEN_ALLOWANCE_EXHAUSTED",
        "The triklz API key token allowance is exhausted",
        { httpStatus: response.status },
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new TriklzProviderError(
        "AUTHENTICATION_FAILED",
        "triklz rejected the API credentials or permissions",
        { httpStatus: response.status },
      );
    }

    if (response.status === 429) {
      throw new TriklzProviderError(
        "RATE_LIMITED",
        "triklz rate limit reached",
        { httpStatus: response.status, retryable: true },
      );
    }

    throw new TriklzProviderError(
      "UPSTREAM_ERROR",
      `triklz returned HTTP ${response.status}`,
      {
        httpStatus: response.status,
        retryable: response.status >= 500,
      },
    );
  }

  return parseModels(payload);
}

export interface TriklzChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface TriklzChatRequest {
  model: string;
  messages: TriklzChatMessage[];
  maxOutputTokens: number;
  temperature?: number;
}

export interface TriklzChatUsageReservation {
  model: string;
  maxOutputTokens: number;
  inputCharacters: number;
}

export interface TriklzChatOptions extends TriklzProviderOptions {
  /** Must remain false until paid/free allowance is explicitly verified. */
  enabled: boolean;
  /** The caller must reserve its own hard usage budget before inference. */
  reserveUsage: (usage: TriklzChatUsageReservation) => Promise<boolean>;
}

export interface TriklzChatResult {
  id?: string;
  model: string;
  content: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

/**
 * Bounded, non-streaming Chat Completions adapter. It never retries inference:
 * a timeout or upstream failure may have consumed provider quota already.
 */
export async function createTriklzChatCompletion(
  options: TriklzChatOptions,
  request: TriklzChatRequest,
): Promise<TriklzChatResult> {
  if (!options.enabled) {
    throw new TriklzProviderError(
      "GENERATION_DISABLED",
      "triklz inference is disabled until usage allowance and pricing are approved",
    );
  }

  const model = request.model.trim();
  const messages = request.messages;
  const maxOutputTokens = request.maxOutputTokens;
  const inputCharacters = Array.isArray(messages)
    ? messages.reduce((total, message) => total + (typeof message?.content === "string" ? message.content.length : 0), 0)
    : 0;
  const messagesValid = Array.isArray(messages)
    && messages.length >= 1
    && messages.length <= 16
    && messages.every((message) =>
      message &&
      ["system", "user", "assistant"].includes(message.role) &&
      typeof message.content === "string" &&
      message.content.trim().length > 0
    );
  const temperature = request.temperature ?? 0.3;

  if (
    !model || model.length > 200 ||
    !messagesValid || inputCharacters > 32_000 ||
    !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 2_048 ||
    !Number.isFinite(temperature) || temperature < 0 || temperature > 2
  ) {
    throw new TriklzProviderError(
      "INVALID_REQUEST",
      "triklz chat request is outside the configured model/input/output limits",
    );
  }

  const normalized = options.baseUrl.trim().replace(/\/+$/, "");
  let endpoint: string;
  try {
    const url = new URL(`${normalized}/chat/completions`);
    if (url.protocol !== "https:" && url.hostname !== "localhost") throw new Error("insecure_url");
    endpoint = url.toString();
  } catch {
    throw new TriklzProviderError("CONFIGURATION_ERROR", "triklz base URL is invalid or insecure");
  }

  if (!options.apiKey.trim()) {
    throw new TriklzProviderError("CONFIGURATION_ERROR", "triklz API key is missing");
  }

  let reserved = false;
  try {
    reserved = await options.reserveUsage({ model, maxOutputTokens, inputCharacters });
  } catch {
    throw new TriklzProviderError(
      "BUDGET_RESERVATION_FAILED",
      "triklz usage budget could not be reserved",
    );
  }
  if (!reserved) {
    throw new TriklzProviderError(
      "BUDGET_RESERVATION_FAILED",
      "triklz usage budget rejected this request",
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 45_000);
  let response: Response;
  let payload: unknown;
  try {
    response = await (options.fetchImpl ?? fetch)(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: maxOutputTokens,
        temperature,
        stream: false,
      }),
      signal: controller.signal,
    });
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
  } catch {
    throw new TriklzProviderError(
      "NETWORK_ERROR",
      "triklz inference outcome is unknown; do not retry automatically",
      { retryable: false },
    );
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const upstreamCode = parseErrorCode(payload);
    if (response.status === 402 || upstreamCode === "api_key_token_limit_exceeded") {
      throw new TriklzProviderError(
        "TOKEN_ALLOWANCE_EXHAUSTED",
        "The triklz API key token allowance is exhausted",
        { httpStatus: response.status },
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new TriklzProviderError(
        "AUTHENTICATION_FAILED",
        "triklz rejected the API credentials or permissions",
        { httpStatus: response.status },
      );
    }
    if (response.status === 429) {
      throw new TriklzProviderError(
        "RATE_LIMITED",
        "triklz rate limit reached; do not retry automatically",
        { httpStatus: response.status, retryable: false },
      );
    }
    throw new TriklzProviderError(
      "UPSTREAM_ERROR",
      `triklz inference returned HTTP ${response.status}; do not retry automatically`,
      { httpStatus: response.status, retryable: false },
    );
  }

  if (!payload || typeof payload !== "object") {
    throw new TriklzProviderError("INVALID_RESPONSE", "triklz returned an invalid chat response");
  }
  const body = payload as Record<string, unknown>;
  const choices = Array.isArray(body.choices) ? body.choices : [];
  const choice = choices[0] && typeof choices[0] === "object"
    ? choices[0] as Record<string, unknown>
    : undefined;
  const message = choice?.message && typeof choice.message === "object"
    ? choice.message as Record<string, unknown>
    : undefined;
  if (typeof message?.content !== "string") {
    throw new TriklzProviderError("INVALID_RESPONSE", "triklz chat response contains no text content");
  }

  const usage = body.usage && typeof body.usage === "object"
    ? body.usage as Record<string, unknown>
    : {};
  const promptTokens = Number.isSafeInteger(usage.prompt_tokens) ? usage.prompt_tokens as number : undefined;
  const completionTokens = Number.isSafeInteger(usage.completion_tokens) ? usage.completion_tokens as number : undefined;
  const totalTokens = Number.isSafeInteger(usage.total_tokens)
    ? usage.total_tokens as number
    : promptTokens !== undefined && completionTokens !== undefined
      ? promptTokens + completionTokens
      : undefined;

  return {
    ...(typeof body.id === "string" ? { id: body.id } : {}),
    model: typeof body.model === "string" ? body.model : model,
    content: message.content,
    ...(promptTokens === undefined ? {} : { promptTokens }),
    ...(completionTokens === undefined ? {} : { completionTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
  };
}
