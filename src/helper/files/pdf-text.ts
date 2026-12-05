import { extractText } from "unpdf";

const textLimit = 100_000;

/** Extraction failure must not prevent the caller from reading the PDF bytes. */
export async function pdfText(bytes: Uint8Array) {
  try {
    const { text, totalPages } = await extractText(new Uint8Array(bytes), {
      mergePages: true,
    });
    const pages = `${totalPages} page${totalPages === 1 ? "" : "s"}`;
    if (!text.trim()) {
      return {
        text: `No extractable text (${pages}); this PDF may be scanned.`,
        totalPages,
        summary: `${pages}. No extractable text; this PDF may be scanned.`,
      };
    }
    const truncated = text.length > textLimit;
    const note = truncated ? " Text truncated at 100000 characters." : "";
    return {
      text: `${pages}.${note}\n\n${text.slice(0, textLimit)}`,
      totalPages,
      summary: `${pages}.${note}`,
    };
  } catch {
    return {
      text: "PDF text extraction failed; page count unavailable. The PDF resource is still attached.",
      summary: "Text extraction failed; page count unavailable.",
    };
  }
}
