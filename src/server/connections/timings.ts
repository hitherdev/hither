// Every connection, identity and sign-in expiry. Import these; don't repeat the numbers.

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;
export const dayMs = 24 * hour;

/** A setup link and its pairing code expire 10 minutes after the request. */
export const setupExpiryMs = 10 * minute;
/** Temporary access lasts a day unless the agent asks for less. */
export const maxTemporarySeconds = dayMs / second;
/** An expired connection can still be made lasting for 12 hours. */
export const extensionGraceMs = 12 * hour;
/** After an extension decision, the next request waits 10 minutes. */
export const extensionCooldownMs = 10 * minute;

/** A claim link lasts 10 minutes. */
export const claimExpiryMs = 10 * minute;
/** An anonymous agent with no live connection is deleted after 7 idle days. */
export const anonymousIdleMs = 7 * dayMs;

/** A submitted OAuth consent is remembered for 10 minutes, so it can't be sent twice. */
export const consentSubmissionMs = 10 * minute;
/** OAuth discovery documents are cached for 5 minutes. */
export const discoveryTtlSeconds = (5 * minute) / second;
/** A sign-in code lasts 5 minutes. */
export const otpExpirySeconds = (5 * minute) / second;
