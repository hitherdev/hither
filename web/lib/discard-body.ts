// workerd drops keep-alive connections without `Connection: close` if a request
// body is left unread, breaking pooled clients like Vite dev. Drain small
// bodies to keep reuse healthy; cancel larger or slow ones.
const discardLimits = { bytes: 1024 * 1024, milliseconds: 1000 };

export async function discardUnreadBody(
  request: Request,
  limits = discardLimits
) {
  if (!request.body || request.bodyUsed || request.body.locked) {
    return;
  }
  const reader: ReadableStreamDefaultReader<unknown> = request.body.getReader();
  const timer = setTimeout(() => {
    reader.cancel().catch(ignore);
  }, limits.milliseconds);
  try {
    let bytes = 0;
    while (bytes <= limits.bytes) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      bytes += ArrayBuffer.isView(value) ? value.byteLength : 1;
    }
    await reader.cancel();
  } catch {
    // The client stopped sending, so there is no connection left to keep.
  } finally {
    clearTimeout(timer);
  }
}

function ignore() {
  // Cancelling a body the client already abandoned has nothing to report.
}
