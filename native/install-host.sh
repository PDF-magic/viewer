#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: ./native/install-host.sh CHROME_EXTENSION_ID [PDF_MAGIC_ENHANCER_DIR] [--fork-if-available] [--repo URL] [--directory PATH]

Register the PDF Magic enhancer native-messaging host for Chrome and Brave.
If PDF_MAGIC_ENHANCER_DIR is omitted, a sibling ../enhancer checkout is reused
when available; otherwise the installer creates a managed enhancer checkout.
With --fork-if-available, an authenticated GitHub CLI session creates or reuses
your personal fork before cloning. If GitHub CLI is unavailable, upstream is used.
Use --repo URL to select an existing GitHub fork explicitly. --directory PATH
clones into that folder or reuses an existing matching local checkout.
EOF
}

if [[ $# -lt 1 ]]; then
  usage >&2
  exit 2
fi

extension_id=$1
shift
if [[ ! "$extension_id" =~ ^[a-p]{32}$ ]]; then
  printf 'Expected a 32-character Chrome/Brave extension ID.\n' >&2
  exit 2
fi

enhancer_arg=""
repository_arg=""
fork_if_available=false
while (( $# > 0 )); do
  case "$1" in
    --fork-if-available)
      fork_if_available=true
      shift
      ;;
    --repo|--directory)
      if [[ $# -lt 2 || -z "$2" ]]; then
        printf 'Missing value after %s\n' "$1" >&2
        exit 2
      fi
      if [[ "$1" == "--repo" ]]; then
        repository_arg=$2
      else
        enhancer_arg=$2
      fi
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    --*)
      printf 'Unknown option: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [[ -n "$enhancer_arg" ]]; then
        printf 'Pass at most one PDF_MAGIC_ENHANCER_DIR.\n' >&2
        exit 2
      fi
      enhancer_arg=$1
      shift
      ;;
  esac
done

if [[ -n "$repository_arg" && ! "$repository_arg" =~ ^https://github[.]com/[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+([.]git)?/?$ ]]; then
  printf 'Repository must be an HTTPS github.com/owner/repository URL.\n' >&2
  exit 2
fi
if [[ -n "$repository_arg" && "$fork_if_available" == "true" ]]; then
  printf 'Choose --repo or --fork-if-available, not both.\n' >&2
  exit 2
fi

if [[ "${PDF_MAGIC_SETUP_APPROVED:-0}" != "1" ]]; then
  cat <<EOF
PDF Magic enhancer setup will:
  - acquire or reuse a local PDF-magic/enhancer checkout
  - link the native-messaging bridge to this viewer checkout when available
  - register that bridge for Chrome and Brave

EOF
  if "$fork_if_available"; then
    printf '%s\n' 'If GitHub CLI is signed in, setup may create or reuse your GitHub fork of PDF-magic/enhancer.'
  fi
  if [[ ! -t 0 ]]; then
    printf '%s\n' 'Refusing non-interactive setup without PDF_MAGIC_SETUP_APPROVED=1.' >&2
    exit 3
  fi
  read -r -p "Continue? [y/N] " answer
  case "$answer" in
    y|Y|yes|YES) ;;
    *) printf '%s\n' 'Setup cancelled.'; exit 0 ;;
  esac
fi

source_path=${BASH_SOURCE[0]:-}
script_dir=""
viewer_dir=""
if [[ -n "$source_path" && -f "$source_path" ]]; then
  script_dir=$(CDPATH= cd -- "$(dirname -- "$source_path")" && pwd)
  viewer_dir=$(CDPATH= cd -- "$script_dir/.." && pwd)
fi

case "$(uname -s)" in
  Darwin)
    manifest_dirs=(
      "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
      "$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
    )
    managed_enhancer_dir="$HOME/Library/Application Support/PDF Magic/Enhancer"
    ;;
  Linux)
    manifest_dirs=(
      "$HOME/.config/google-chrome/NativeMessagingHosts"
      "$HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts"
    )
    managed_enhancer_dir="$HOME/.local/share/pdf-magic/enhancer"
    ;;
  *)
    printf 'Unsupported platform for automatic Chrome/Brave native-host registration.\n' >&2
    exit 1
    ;;
esac

github_repository_path() {
  local url
  url=$(printf '%s' "$1" | LC_ALL=C tr '[:upper:]' '[:lower:]')
  case "$url" in
    https://github.com/*) url=${url#https://github.com/} ;;
    git@github.com:*) url=${url#git@github.com:} ;;
    ssh://git@github.com/*) url=${url#ssh://git@github.com/} ;;
    *) return 1 ;;
  esac
  url=${url%/}
  url=${url%.git}
  [[ "$url" =~ ^[a-z0-9_.-]+/[a-z0-9_.-]+$ ]] || return 1
  printf '%s\n' "$url"
}

checkout_repository() {
  local origin
  # A subdirectory can inherit its parent repository's origin. Require the root
  # of a working tree, including linked worktrees whose .git entry is a file.
  [[ "$(git -C "$1" rev-parse --is-inside-work-tree --show-prefix 2>/dev/null)" == "true" ]] || return 1
  origin=$(git -C "$1" remote get-url origin 2>/dev/null) || return 1
  github_repository_path "$origin"
}

is_pdf_magic_fork() {
  [[ "$(gh api "repos/$1" --jq 'if .fork and .parent.full_name == "PDF-magic/enhancer" then "yes" else "no" end' 2>/dev/null || true)" == "yes" ]]
}

if ! command -v git >/dev/null 2>&1; then
  printf 'git is required to find or acquire PDF-magic/enhancer.\n' >&2
  exit 1
fi

repository_url="${repository_arg:-https://github.com/PDF-magic/enhancer.git}"
chosen_name=$(github_repository_path "$repository_url")
enhancer_dir=$enhancer_arg
if [[ "$enhancer_dir" == '~/'* ]]; then
  enhancer_dir="$HOME/${enhancer_dir:2}"
fi
if [[ -z "$enhancer_dir" && -z "$repository_arg" && -n "$viewer_dir" ]]; then
  sibling="$viewer_dir/../enhancer"
  if [[ "$(checkout_repository "$sibling")" == "$chosen_name" ]]; then
    enhancer_dir=$(CDPATH= cd -- "$sibling" && pwd)
  fi
fi
if [[ -z "$enhancer_dir" ]]; then
  enhancer_dir=$managed_enhancer_dir
fi

if [[ -e "$enhancer_dir" || -L "$enhancer_dir" ]]; then
  if ! existing_name=$(checkout_repository "$enhancer_dir"); then
    printf 'Choose the root of an existing GitHub Enhancer checkout or a new folder: %s\n' "$enhancer_dir" >&2
    exit 1
  fi
  if [[ "$existing_name" != "$chosen_name" ]]; then
    if [[ -n "$repository_arg" ]] || ! "$fork_if_available" || ! command -v gh >/dev/null 2>&1 ||
       ! is_pdf_magic_fork "$existing_name"; then
      printf 'Existing checkout at %s does not match selected repository %s.\n' "$enhancer_dir" "$repository_url" >&2
      printf 'Choose a different local checkout folder, or select the existing repository URL.\n' >&2
      exit 1
    fi
  fi
  printf 'Reusing enhancer checkout: %s\n' "$enhancer_dir"
else
  if [[ -z "$repository_arg" ]] && "$fork_if_available" && command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    github_login=$(gh api user --jq .login 2>/dev/null || true)
    if [[ -n "$github_login" ]]; then
      if ! is_pdf_magic_fork "$github_login/enhancer"; then
        gh api --method POST repos/PDF-magic/enhancer/forks >/dev/null 2>&1 || true
        for _ in {1..20}; do
          is_pdf_magic_fork "$github_login/enhancer" && break
          sleep 0.5
        done
      fi
      if is_pdf_magic_fork "$github_login/enhancer"; then
        repository_url="https://github.com/$github_login/enhancer.git"
        printf 'Using GitHub fork: %s/enhancer\n' "$github_login"
      else
        printf '%s\n' 'Could not prepare a matching personal fork; cloning PDF-magic/enhancer instead.' >&2
      fi
    fi
  fi

  mkdir -p "$(dirname -- "$enhancer_dir")"
  printf 'Cloning enhancer into %s\n' "$enhancer_dir"
  git clone "$repository_url" "$enhancer_dir"
fi

# The user's explicit installer run also provisions isolated Python packages.
# Older forks without the setup script retain the legacy interpreter fallback.
python_setup="$enhancer_dir/setup/python.sh"
if [[ ! -f "$python_setup" ]]; then
  python_setup="$enhancer_dir/setup-python-env.sh"
fi
if [[ -f "$python_setup" ]]; then
  printf 'Setting up the PDF Enhancer Python virtual environment...\n'
  /bin/bash "$python_setup"
fi

config_dir="$HOME/.config/pdf-magic"
config_path="$config_dir/enhancer-host.json"
host_install_dir="$config_dir/native"
host_path="$host_install_dir/pdfmagic-enhancer-host.py"
host_source=""
if [[ -n "$script_dir" && -f "$script_dir/pdfmagic-enhancer-host.py" ]]; then
  host_source="$script_dir/pdfmagic-enhancer-host.py"
fi

mkdir -p "$config_dir" "$host_install_dir" "${manifest_dirs[@]}"

if [[ -n "$host_source" ]]; then
  cp "$host_source" "$host_path"
else
  if ! command -v curl >/dev/null 2>&1; then
    printf 'curl is required when install-host.sh is run without the viewer checkout.\n' >&2
    exit 1
  fi
  temporary_host="$host_path.tmp"
  trap 'rm -f -- "$temporary_host"' EXIT
  curl -fsSL "https://raw.githubusercontent.com/PDF-magic/viewer/main/native/pdfmagic-enhancer-host.py" -o "$temporary_host"
  mv "$temporary_host" "$host_path"
  trap - EXIT
fi
chmod +x "$host_path"

if ! command -v python3 >/dev/null 2>&1; then
  printf 'python3 is required to register the PDF Magic native host.\n' >&2
  exit 1
fi

linked_source=""
if [[ -n "$host_source" && -f "$viewer_dir/manifest.json" && -f "$viewer_dir/src/viewer.html" ]]; then
  linked_source=$host_source
fi

python3 - "$config_path" "$host_path" "$enhancer_dir" "$extension_id" "$linked_source" "${manifest_dirs[@]}" <<'PY'
import json
from pathlib import Path
import sys

config_path, host_path, enhancer_dir, extension_id, linked_source, *manifest_dirs = sys.argv[1:]

if linked_source:
    # Keep the registered path stable while loading the checkout on every launch.
    # Retain the installed copy for when the checkout is moved or unavailable.
    installed = Path(host_path)
    fallback = installed.with_name("pdfmagic-enhancer-host-fallback.py")
    installed.replace(fallback)
    installed.write_text(
        "#!/usr/bin/env python3\n"
        '"""Load the current viewer helper, with an installed fallback."""\n'
        "from pathlib import Path\n"
        "import runpy\n"
        f"source = Path({str(Path(linked_source).resolve())!r})\n"
        f"fallback = Path({str(fallback)!r})\n"
        'runpy.run_path(str(source if source.is_file() else fallback), run_name="__main__")\n'
    )
    installed.chmod(0o755)
    print(f"Linked native bridge to: {linked_source}")

Path(config_path).write_text(
    json.dumps({"enhancer_dir": str(Path(enhancer_dir).resolve())}, indent=2) + "\n"
)
manifest = json.dumps(
    {
        "name": "org.pdfmagic.enhancer",
        "description": "Run the local PDF Magic enhancer for the PDF Viewer extension",
        "path": str(Path(host_path).resolve()),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{extension_id}/"],
    },
    indent=2,
) + "\n"
for manifest_dir in manifest_dirs:
    manifest_path = Path(manifest_dir) / "org.pdfmagic.enhancer.json"
    manifest_path.write_text(manifest)
    print(f"Installed native host: {manifest_path}")
PY

printf 'Configured enhancer: %s\n' "$enhancer_dir"
printf 'Installed native bridge: %s\n' "$host_path"
for required_tool in ocrmypdf qpdf; do
  if ! command -v "$required_tool" >/dev/null 2>&1; then
    printf 'Enhance needs %s. On macOS install the OCR dependencies with: brew install ocrmypdf\n' "$required_tool" >&2
  fi
done
