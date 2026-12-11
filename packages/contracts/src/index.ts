export type Niche = "girls" | "animals";

export type TaskStatus =
  | "queued"
  | "leased"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";

export type PublicationStatus =
  | "draft"
  | "ready"
  | "approved"
  | "uploading"
  | "publish_unknown"
  | "published"
  | "failed";

export type ProviderCapability =
  | "text_generation"
  | "vision"
  | "image_generation"
  | "image_editing"
  | "text_to_video"
  | "image_to_video"
  | "speech_generation"
  | "audio_generation";

export interface TaskEnvelope<TPayload = Record<string, unknown>> {
  taskId: string;
  taskType: string;
  idempotencyKey: string;
  attempt: number;
  maxAttempts: number;
  payload: TPayload;
  createdAt: string;
}

export interface ProviderModel {
  providerId: string;
  modelId: string;
  capabilities: ProviderCapability[];
  pricingKnown: boolean;
  enabled: boolean;
}

export interface VideoRenderSpec {
  width: 1080;
  height: 1920;
  fps: 30;
  format: "mp4";
  videoCodec: "h264";
  audioCodec: "aac";
  durationSeconds: number;
}

export interface CostReservation {
  reservationId: string;
  taskId: string;
  providerId: string;
  estimatedUsd: number;
  status: "reserved" | "settled" | "released";
}
