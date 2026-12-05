export function elements(xml: string, tag: string): string[] {
  return [
    ...xml.matchAll(
      new RegExp(`<(${tag})(?=[\\s/>])[^>]*?(?:/>|>[\\s\\S]*?</\\1>)`, "g")
    ),
  ].map((match) => match[0]);
}
export function attribute(xml: string, name: string): string {
  const match = new RegExp(`\\b${name}=["']([^"']*)["']`).exec(xml);
  return decodeXml(match?.[1] ?? "");
}
function decodeXml(text: string): string {
  const entities: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
  };
  return text.replaceAll(
    /&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
    (_, entity: string) => {
      if (!entity.startsWith("#")) {
        return entities[entity] ?? "";
      }
      const code = entity.startsWith("#x")
        ? Number.parseInt(entity.slice(2), 16)
        : Number(entity.slice(1));
      return String.fromCodePoint(code);
    }
  );
}
export function textRuns(xml: string, tag: string): string {
  return elements(xml, tag)
    .map((run) => decodeXml(run.replaceAll(/<[^>]*>/g, "")))
    .join("");
}
