export function browserHeadless(
  os = process.platform,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return (
    env.HITHER_BROWSER_HEADLESS === "1" ||
    (os === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY)
  );
}
