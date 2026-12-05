import type { Operation } from "./operations.js";

/** Transfers queue on their own, so they are never jobs. */
export type QueuedOperation = Exclude<Operation, `bulk.${string}`>;
export type JobStatus =
  | "queued"
  | "waiting_on_person"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "expired"
  | "outcome_unknown";
export interface QueuedJob {
  jobId: string;
  status: "queued";
  computerState: "online" | "offline";
  expiresAt: number;
  /** The interpreted deadline as an ISO 8601 UTC time. */
  waitUntil: string;
  instructions: string;
}
export interface Job {
  jobId: string;
  deviceId: string;
  operation: QueuedOperation;
  status: JobStatus;
  submittedAt: number;
  expiresAt: number;
  reply?: { id: string; ok: boolean; result?: unknown; error?: string };
  error?: string;
  progress?: {
    status: "running" | "waiting_on_person";
    reason?: string;
    path?: string;
  };
}
