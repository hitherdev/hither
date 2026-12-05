// Every job, wait, expiry and retention time. Import these; don't repeat the numbers.

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;

/**
 * How long an online call waits for its reply before it becomes a job.
 * `files.read` gets longer because PDFs and large media take a while to read;
 * a macOS privacy prompt still returns at once as `waiting_on_person`.
 */
const directAnswerMs = {
  default: 5 * second,
  "files.read": 15 * second,
};

export function directAnswerFor(operation: string): number {
  return operation === "files.read"
    ? directAnswerMs["files.read"]
    : directAnswerMs.default;
}

/** The broker gives up on a reply after this long without a reply or heartbeat. */
export const replyTimeoutMs = 60 * second;
/** A running job with no contact for this long becomes `outcome_unknown`. */
export const staleDispatchMs = 70 * second;
/** A queued command's connection is rechecked this long after its last contact. */
export const terminalCheckMs = 15 * minute;
/** While the queue drains, the broker keeps an alarm this close, in case it restarts. */
export const recoveryAlarmMs = 75 * second;
/** Gap between queued jobs while draining. */
export const nextJobMs = 100;
/** Wait after the helper refused delivery (offline, busy or out of date). */
export const undeliveredRetryMs = 30 * second;
/** Wait before retrying retention cleanup after a storage error (e.g. R2). */
export const pruneRetryMs = minute;

/** Queued work waits 30 minutes unless the agent asks for up to 12 hours. */
export const defaultQueueWaitMs = 30 * minute;
export const maxQueueWaitMs = 12 * hour;
export const minQueueWaitMs = minute;

/** A finished job stays readable for an hour, a queued command's result for a day. */
export const resultRetentionMs = hour;
export const terminalResultRetentionMs = 24 * hour;
/** The broker's call log keeps 30 days of activity. */
export const callRetentionMs = 30 * 24 * hour;

/** One broker wait; the Worker repeats it until its own deadline. */
export const waitChunkMs = 50 * second;
/** REST and SDK `jobs/wait` return after this long without a final status. */
export const restWaitMs = 55 * second;
/** How often an MCP task host should poll a task it can't wait on. */
export const taskPollIntervalMs = 5 * second;
/** Pause before retrying a broker wait that failed. */
export const waitRetryMs = second;
