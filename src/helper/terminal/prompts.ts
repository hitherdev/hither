import { stripVTControlCharacters } from "node:util";

export function endsWithPrompt(output: string): boolean {
  const line = stripVTControlCharacters(output).split(/\r?\n/).at(-1) ?? "";
  const patterns = [
    /^(?:>>>|\.\.\.|>) $/,
    /^In \[\d+\]: $/,
    /^irb(?:\([^\n)]+\))?:\d+(?::\d+)?[>*] $/,
    /^(?:mysql|sqlite)> $/,
    /^ {3}\.\.\.> $/,
    /^[\w.-]+[=-][>#] $/,
    /^(?:[$#]|(?:bash|sh|zsh)(?:-[\d.]+)?[$#]) $/,
    /^[\w.-]+@[\w.-]+(?::[^\n]*)?[$#] $/,
    /^(?:\[sudo\] )?(?:enter )?(?:password|passphrase)(?: for [^:\n]+)?: ?$/i,
    /^(?:Enter|Select|Choose|Confirm) [^\n]{1,160}[?:] $/,
    /^(?:Continue|Proceed|Retry)(?: \[[yYnN/]+\])?\? $/,
  ];
  return patterns.some((pattern) => pattern.test(line));
}
