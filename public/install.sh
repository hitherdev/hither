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
case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) echo 'Use the Windows PowerShell installer on Windows.' >&2; exit 1 ;; esac
case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) echo 'Unsupported processor architecture.' >&2; exit 1 ;; esac
if [ "$os" = darwin ]; then
  IFS=. read -r macos_major macos_minor _ <<< "$(sw_vers -productVersion)"
  if [ "$macos_major" -lt 13 ] || { [ "$macos_major" -eq 13 ] && [ "${macos_minor:-0}" -lt 5 ]; }; then
    echo 'Hither needs macOS 13.5 or newer. Update macOS, then run setup again.' >&2
    exit 1
  fi
fi
target="${os}-${arch}"
origin_suffix="$(printf '%s' "$base_url" | sha256 | cut -c 1-12)"
install_dir="${HOME}/.local/share/hither/${origin_suffix}"
bin_dir="${HOME}/.local/bin"
mkdir -p "$install_dir" "$bin_dir"
work="$(mktemp -d "${install_dir}/.install-XXXXXX")"
trap 'rm -rf "$work"' EXIT

# latest.json holds the signed manifest as escaped JSON text. The helper
# checks its signature on every update; setup trusts the deployment's HTTPS.
curl --fail --silent --show-error --location "${base_url}/downloads/latest.json" -o "${work}/latest.json"
manifest="$(tr -d '\\\n' < "${work}/latest.json")"
version="$(printf '%s' "$manifest" | grep -o '"version":"[0-9]*\.[0-9]*\.[0-9]*"' | head -n 1 | cut -d '"' -f 4)"
entry="$(printf '%s' "$manifest" | grep -o "\"${target}\":{[^}]*}" | head -n 1 || true)"
file="$(printf '%s' "$entry" | grep -o '"file":"[^"]*"' | cut -d '"' -f 4)"
# A release can skip a target, whose entry then names an earlier version.
own_version="$(printf '%s' "$entry" | grep -o '"version":"[0-9]*\.[0-9]*\.[0-9]*"' | cut -d '"' -f 4 || true)"
version="${own_version:-$version}"
expected="$(printf '%s' "$entry" | grep -o '"sha256":"[0-9a-f]\{64\}"' | cut -d '"' -f 4)"
if [ -z "$version" ] || [ -z "$file" ] || [ -z "$expected" ]; then
  echo "This Hither deployment has no helper release for ${target} yet." >&2
  exit 1
fi
case "$file" in */*|*..*) echo 'Invalid release manifest.' >&2; exit 1 ;; esac
echo "Installing the Hither helper ${version}."
curl --fail --silent --show-error --location "${base_url}/downloads/${version}/${file}" -o "${work}/${file}"
test "$(sha256 "${work}/${file}")" = "$expected" || { echo 'Download checksum mismatch.' >&2; exit 1; }

if [ "$os" = darwin ]; then
  # A signed app: ditto keeps its signature intact.
  /usr/bin/ditto -x -k "${work}/${file}" "${work}/app"
  test -x "${work}/app/Hither.app/Contents/MacOS/Hither" || { echo 'Invalid Hither app archive.' >&2; exit 1; }
  # Applications, like the disk image; a separate setup keeps its own copy.
  apps="$install_dir"
  if [ "$base_url" = 'https://hither.dev' ] && [ -z "${HITHER_STATE_DIR:-}" ]; then
    apps=/Applications
    if [ ! -w "$apps" ]; then apps="${HOME}/Applications"; mkdir -p "$apps"; fi
  fi
  if [ -d "${apps}/Hither.app" ]; then
    mv "${apps}/Hither.app" "${work}/previous.app"
  fi
  /usr/bin/ditto "${work}/app/Hither.app" "${apps}/Hither.app"
  # Open in Hither links work at once, without waiting for Spotlight.
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "${apps}/Hither.app" || true
  executable="${apps}/Hither.app/Contents/MacOS/Hither"
  echo "Hither is in ${apps}."
else
  release="${install_dir}/releases/${version}"
  if [ ! -x "${release}/hither" ]; then
    mkdir -p "${work}/release" "${install_dir}/releases"
    tar -xzf "${work}/${file}" -C "${work}/release"
    test -x "${work}/release/hither" || { echo 'Invalid Hither release archive.' >&2; exit 1; }
    "${work}/release/hither" --version >/dev/null || { echo 'The Hither helper cannot start on this computer.' >&2; exit 1; }
    rm -rf "$release"
    mv "${work}/release" "$release"
  fi
  ln -sfn "releases/${version}" "${install_dir}/current.tmp"
  mv -T "${install_dir}/current.tmp" "${install_dir}/current"
  executable="${install_dir}/current/hither"
fi

state_dir="${HITHER_STATE_DIR:-${HOME}/.hither}"
if [ -z "${HITHER_STATE_DIR:-}" ] && [ -f "${state_dir}/device.json" ]; then
  saved_url="$(tr -d '\n' < "${state_dir}/device.json" | grep -o '"url": *"[^"]*"' | head -n 1 | cut -d '"' -f 4)"
  if [ "$saved_url" != "$base_url" ]; then state_dir="${HOME}/.hither/connections/${origin_suffix}"; fi
fi
launcher="${bin_dir}/hither"
if [ "$state_dir" != "${HOME}/.hither" ]; then state_suffix="$(printf %s "$state_dir" | sha256 | cut -c 1-12)"; launcher="${bin_dir}/hither-${state_suffix}"; fi
printf '#!/usr/bin/env bash\nexport HITHER_STATE_DIR=%q\nexport HITHER_URL=%q\nexec %q "$@"\n' "$state_dir" "$base_url" "$executable" > "$launcher"
chmod 700 "$launcher"
missing=''
# The window, tray and desktop Stop control need these X11 keyboard libraries.
if [ "$os" = linux ] && [ -n "${DISPLAY:-}" ] && command -v ldconfig >/dev/null 2>&1; then
  for library in libxkbcommon-x11.so.0 libxcb-xkb.so.1; do
    ldconfig -p 2>/dev/null | grep -F "$library" >/dev/null || missing="${missing} ${library}"
  done
  if [ -n "$missing" ]; then
    printf '  The Hither window needs%s. On Debian or Ubuntu: sudo apt install libxkbcommon-x11-0 libxcb-xkb1\n' "$missing"
  fi
fi
paired=0
if [ -n "$setup_code" ]; then
  window=0
  if [ -z "${SSH_CONNECTION:-}${SSH_TTY:-}$missing" ] && { [ "$os" = darwin ] || [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; }; then
    window=1
  fi
  if [ "$1" = "--enroll" ]; then
    HITHER_SETUP_WINDOW="$window" "$launcher" enroll "$setup_code" || paired=$?
  else
    HITHER_SETUP_WINDOW="$window" "$launcher" pair "$setup_code" || paired=$?
  fi
fi
# Start the installed helper even when the code was refused: an earlier version
# may still be running.
if [ -f "${state_dir}/device.json" ]; then "$launcher" service install; fi
# The new version answers by now, so what earlier setups left can go.
if [ "$os" = linux ]; then
  rm -rf "${install_dir}/runtime" "${install_dir}/tray" "${install_dir}/hither-daemon.mjs" "${install_dir}/checksums.json"
elif [ "$apps" != "$install_dir" ]; then
  rm -rf "$install_dir"
fi
if [ "$paired" -ne 0 ]; then exit "$paired"; fi
command_name="$(basename "$launcher")"
if [ "$(command -v "$command_name" || true)" != "$launcher" ]; then
  printf -v command_name '%q' "$launcher"
fi
printf '  Check it:    %s status\n  Disconnect:  %s revoke\n' "$command_name" "$command_name"
