const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const psQuote = (value: string) => `'${value.replaceAll("'", "''")}'`;

export function setupCommands(
  origin: string,
  code?: string,
  enrollment = false
) {
  if (code !== undefined && (code.length === 0 || /[^A-Z0-9]/.test(code))) {
    throw new Error("Invalid setup code");
  }
  const args = code ? ` -s -- ${enrollment ? "--enroll " : ""}${code}` : "";
  return {
    setupCode: code ? `${enrollment ? "E" : "C"}-${code}` : undefined,
    installCommand: `curl -fsSL ${quote(`${origin}/install.sh`)} | bash${args}`,
    windowsInstallCommand: windowsSetupCommand(origin, code, enrollment),
  };
}

function windowsSetupCommand(
  origin: string,
  code: string | undefined,
  enrollment: boolean
): string {
  const args = code ? ` ${psQuote(code)}${enrollment ? " -Enroll" : ""}` : "";
  return `& ([scriptblock]::Create((irm ${psQuote(`${origin}/install.ps1`)})))${args}`;
}
