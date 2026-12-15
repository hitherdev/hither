// No imports and erasable types only: scripts/package-mac.mjs loads this file
// directly with Node's type stripping.

/** The signed Mac app's identity; updates must keep it. */
export const helperBundleIdentifier = "computer.hither.helper";

/**
 * The window and menu bar run from their own nested app. From the outer one,
 * macOS would count Hither as already running and hand them every hither://
 * link and icon click, which only HitherLauncher answers.
 */
export const macUiBundle = "Contents/Helpers/Hither.app";

type PlistValue = string | boolean | PlistValue[] | PlistDict;
interface PlistDict {
  [key: string]: PlistValue;
}

export interface BundleOptions {
  identifier: string;
  /** The file in Contents/MacOS that LaunchServices starts. */
  executable?: string;
  /** Release version; local bundles use build 1 with no short version. */
  version?: string;
  /** Registers hither:// setup links with LaunchServices. */
  connectLinks?: boolean;
}

const privacyFolders = [
  "DesktopFolder",
  "DocumentsFolder",
  "DownloadsFolder",
  "RemovableVolumes",
  "NetworkVolumes",
];

export function bundleInfo(options: BundleOptions): string {
  const info: PlistDict = {
    CFBundleName: "Hither",
    CFBundleDisplayName: "Hither",
    CFBundleIdentifier: options.identifier,
    CFBundleExecutable: options.executable ?? "Hither",
    CFBundleIconFile: "AppIcon.icns",
    CFBundlePackageType: "APPL",
    CFBundleVersion: options.version ?? "1",
    LSUIElement: true,
  };
  if (options.version) {
    info.CFBundleShortVersionString = options.version;
  }
  for (const folder of privacyFolders) {
    info[`NS${folder}UsageDescription`] =
      "An approved agent asked Hither to access files in this location.";
  }
  if (options.connectLinks) {
    info.CFBundleURLTypes = [
      {
        CFBundleURLName: "computer.hither.connect",
        CFBundleURLSchemes: ["hither"],
      },
    ];
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${plistValue(info, "")}
</plist>
`;
}

function plistValue(value: PlistValue, indent: string): string {
  if (typeof value === "boolean") {
    return `${indent}<${value}/>`;
  }
  if (typeof value === "string") {
    return `${indent}<string>${escapeXml(value)}</string>`;
  }
  const inner = `${indent}\t`;
  if (Array.isArray(value)) {
    const items = value.map((item) => plistValue(item, inner));
    return [`${indent}<array>`, ...items, `${indent}</array>`].join("\n");
  }
  const entries = Object.entries(value).flatMap(([key, item]) => [
    `${inner}<key>${escapeXml(key)}</key>`,
    plistValue(item, inner),
  ]);
  return [`${indent}<dict>`, ...entries, `${indent}</dict>`].join("\n");
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
