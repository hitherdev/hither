export class HitherError extends Error {
  readonly code: string;
  readonly status: number;
  readonly requestId?: string;
  constructor(
    code: string,
    status: number,
    requestId?: string,
    options?: ErrorOptions
  ) {
    super(code, options);
    this.name = "HitherError";
    this.code = code;
    this.status = status;
    this.requestId = requestId;
  }

  get outcomeUnknown(): boolean {
    return this.code === "outcome_unknown";
  }
}
