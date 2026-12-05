#!/usr/bin/env bash
set -euo pipefail

# Prints the SHA-256 of a file, or of stdin with no argument.
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$@" | cut -d ' ' -f 1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$@" | cut -d ' ' -f 1
  else
    echo 'Setup needs sha256sum or shasum to check downloads. Install one, then run setup again.' >&2
    return 1
  fi
}

base_url="${HITHER_URL:-}"
if [ -z "$base_url" ]; then base_url='__HITHER_INSTALL_ORIGIN__'; fi
if [ "$base_url" = '__HITHER_'"INSTALL_ORIGIN__" ]; then
  echo 'Download this installer from your Hither deployment, or set HITHER_URL.' >&2
  exit 1
fi
setup_code="${1:-}"
if [ "$setup_code" = "--enroll" ]; then setup_code="${2:?Enrollment code required}"; fi
if [ -n "$setup_code" ]; then
  case "$setup_code" in *[!A-Z0-9]*) echo 'Invalid setup code.' >&2; exit 1 ;; esac
fi
origin_suffix="$(printf '%s' "$base_url" | sha256 | cut -c 1-12)"
install_dir="${HOME}/.local/share/hither/${origin_suffix}"
bin_dir="${HOME}/.local/bin"
mkdir -p "$install_dir" "$bin_dir"
node_executable="$(command -v node || true)"
# A portable Mac bundle needs the official runtime, not a Homebrew-linked Node.
if [ "$(uname -s)" = Darwin ]; then node_executable=""; fi
if [ -z "$node_executable" ] || ! "$node_executable" -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 13) ? 0 : 1)' 2>/dev/null; then
  runtime_version="v26.13.0"
  case "$(uname -s)" in Darwin) runtime_os=darwin ;; Linux) runtime_os=linux ;; *) echo 'Use the Windows PowerShell installer on Windows.' >&2; exit 1 ;; esac
  case "$(uname -m)" in arm64|aarch64) runtime_arch=arm64 ;; x86_64|amd64) runtime_arch=x64 ;; *) echo 'Unsupported processor architecture.' >&2; exit 1 ;; esac
  if [ "$runtime_os" = darwin ]; then
    IFS=. read -r macos_major macos_minor _ <<< "$(sw_vers -productVersion)"
    if [ "$macos_major" -lt 13 ] || { [ "$macos_major" -eq 13 ] && [ "${macos_minor:-0}" -lt 5 ]; }; then
      echo 'Hither needs macOS 13.5 or newer, or Node 22.13 or newer already installed. Update macOS or install Node, then run setup again.' >&2
      exit 1
    fi
  fi
  runtime_name="node-${runtime_version}-${runtime_os}-${runtime_arch}"
  node_executable="${install_dir}/runtime/${runtime_name}/bin/node"
  if [ ! -x "$node_executable" ]; then
    runtime_temp="$(mktemp -d)"
    trap 'rm -rf "$runtime_temp"' EXIT
    echo 'Installing a private runtime for Hither. No system Node installation is needed.'
    curl -fsSL "https://nodejs.org/dist/${runtime_version}/${runtime_name}.tar.gz" -o "${runtime_temp}/node.tar.gz"
    curl -fsSL "https://nodejs.org/dist/${runtime_version}/SHASUMS256.txt" -o "${runtime_temp}/checksums"
    runtime_expected="$(awk -v name="${runtime_name}.tar.gz" '$2 == name { print $1 }' "${runtime_temp}/checksums")"
    runtime_actual="$(sha256 "${runtime_temp}/node.tar.gz")"
    test -n "$runtime_expected" && test "$runtime_expected" = "$runtime_actual" || { echo 'Runtime checksum mismatch.' >&2; exit 1; }
    tar -xzf "${runtime_temp}/node.tar.gz" -C "$runtime_temp"
    # Node 25 and later need libatomic on Linux, which minimal systems lack.
    "${runtime_temp}/${runtime_name}/bin/node" --version >/dev/null 2>&1 || {
      echo 'The runtime cannot start on this computer. On Linux, install libatomic (Debian or Ubuntu: sudo apt install libatomic1; Fedora: sudo dnf install libatomic), or install Node 22.13 or newer, then run setup again.' >&2
      exit 1
    }
    mkdir -p "${install_dir}/runtime"
    if [ ! -d "${install_dir}/runtime/${runtime_name}" ]; then
      mv "${runtime_temp}/${runtime_name}" "${install_dir}/runtime/${runtime_name}"
    fi
    node_executable="${install_dir}/runtime/${runtime_name}/bin/node"
  fi
fi
curl --fail --silent --show-error --location "${base_url}/hither-daemon.mjs" -o "${install_dir}/hither-daemon.mjs.tmp"
curl --fail --silent --show-error --location "${base_url}/checksums.json" -o "${install_dir}/checksums.json.tmp"
expected="$("$node_executable" -e 'const fs=require("fs"); console.log(JSON.parse(fs.readFileSync(process.argv[1], "utf8")).daemonSha256)' "${install_dir}/checksums.json.tmp")"
actual="$(sha256 "${install_dir}/hither-daemon.mjs.tmp")"
test "$expected" = "$actual" || { echo 'Download checksum mismatch.' >&2; exit 1; }
mv "${install_dir}/hither-daemon.mjs.tmp" "${install_dir}/hither-daemon.mjs"
mv "${install_dir}/checksums.json.tmp" "${install_dir}/checksums.json"
# The menu-bar icon is optional; a failed download never stops the install.
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) tray_key=darwin-arm64 ;; Darwin-x86_64) tray_key=darwin-x64 ;;
  Linux-aarch64|Linux-arm64) tray_key=linux-arm64 ;; Linux-x86_64) tray_key=linux-x64 ;;
  *) tray_key="" ;;
esac
if [ -n "$tray_key" ]; then
  mkdir -p "${install_dir}/tray"
  if curl --fail --silent --location "${base_url}/tray/${tray_key}/tray" -o "${install_dir}/tray/tray.tmp"; then
    tray_expected="$("$node_executable" -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log((c.traySha256||{})[process.argv[2]]||"")' "${install_dir}/checksums.json" "$tray_key")"
    tray_actual="$(sha256 "${install_dir}/tray/tray.tmp")"
    if [ -n "$tray_expected" ] && [ "$tray_expected" = "$tray_actual" ]; then
      chmod 755 "${install_dir}/tray/tray.tmp" && mv "${install_dir}/tray/tray.tmp" "${install_dir}/tray/hither-tray"
    else
      rm -f "${install_dir}/tray/tray.tmp"
    fi
  fi
fi
# The Mac app icon is cosmetic too; the helper copies it into its app bundle.
if [ "$(uname -s)" = Darwin ]; then
  if curl --fail --silent --location "${base_url}/brand/AppIcon.icns" -o "${install_dir}/AppIcon.icns.tmp"; then
    icon_expected="$("$node_executable" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).appIconSha256||"")' "${install_dir}/checksums.json")"
    if [ -n "$icon_expected" ] && [ "$icon_expected" = "$(sha256 "${install_dir}/AppIcon.icns.tmp")" ]; then
      mv "${install_dir}/AppIcon.icns.tmp" "${install_dir}/AppIcon.icns"
    else
      rm -f "${install_dir}/AppIcon.icns.tmp"
    fi
  fi
fi
state_dir="${HITHER_STATE_DIR:-${HOME}/.hither}"
if [ -z "${HITHER_STATE_DIR:-}" ] && [ -f "${state_dir}/device.json" ]; then
  saved_url="$("$node_executable" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).url)' "${state_dir}/device.json")"
  if [ "$saved_url" != "$base_url" ]; then state_dir="${HOME}/.hither/connections/${origin_suffix}"; fi
fi
# Keep npm/npx discoverable after the helper moves into its own runtime.
export HITHER_RUNTIME_DIR="$(dirname "$node_executable")"
node_executable="$("$node_executable" "${install_dir}/hither-daemon.mjs" service prepare)"
daemon="${install_dir}/hither-daemon.mjs"
if [ "$(uname -s)" = Darwin ]; then daemon="${install_dir}/Hither.app/Contents/Resources/hither-daemon.mjs"; fi
launcher="${bin_dir}/hither"
if [ "$state_dir" != "${HOME}/.hither" ]; then state_suffix="$(printf %s "$state_dir" | sha256 | cut -c 1-12)"; launcher="${bin_dir}/hither-${state_suffix}"; fi
printf '#!/usr/bin/env bash\nexport HITHER_STATE_DIR=%q\nexport HITHER_URL=%q\nexport HITHER_RUNTIME_DIR=%q\nexec %q %q "$@"\n' "$state_dir" "$base_url" "$HITHER_RUNTIME_DIR" "$node_executable" "$daemon" > "$launcher"
chmod 700 "$launcher"
if [ "${1:-}" != "" ]; then
  if [ "$1" = "--enroll" ]; then
    "$launcher" enroll "${2:?Enrollment code required}"
  else
    HITHER_URL="$base_url" "$launcher" pair "$1"
  fi
fi
# Start the helper after pairing, and repair it on reinstall without a new code.
if [ -f "${state_dir}/device.json" ]; then "$launcher" service install; fi
command_name="$(basename "$launcher")"
if [ "$(command -v "$command_name" || true)" != "$launcher" ]; then
  printf -v command_name '%q' "$launcher"
fi
printf '  Check it:    %s status\n  Disconnect:  %s revoke\n' "$command_name" "$command_name"

