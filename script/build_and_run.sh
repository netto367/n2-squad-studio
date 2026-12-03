#!/bin/sh
set -eu
APP_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
if [ -z "${N2_SIGNING_IDENTITY:-}" ] || [ "$N2_SIGNING_IDENTITY" = "-" ]; then
    printf '%s\n' 'Defina N2_SIGNING_IDENTITY com uma identidade de certificado Apple antes do build.' >&2
    exit 2
fi
if [ "${1:-}" != "--build-only" ] && /usr/bin/pgrep -f "$HOME/Applications/N2 Squad Studio.app/Contents/MacOS/n2-studio" >/dev/null 2>&1; then
    printf '%s\n' 'Feche N² Squad Studio normalmente antes de atualizar. O processo ativo foi preservado.' >&2
    exit 1
fi
"$APP_DIR/build.sh" build --offline --locked --features distribution
python3 "$APP_DIR/package.py"
if [ "${1:-}" != "--build-only" ]; then
    PACKAGE="$APP_DIR/dist/N2-Squad-Studio.zip"
    STAGING=$(/usr/bin/mktemp -d)
    trap '/bin/rm -rf "$STAGING"' EXIT HUP INT TERM
    /usr/bin/ditto -x -k "$PACKAGE" "$STAGING"
    "$STAGING/Instalar N2 Squad Studio.command"
    /bin/rm -rf "$STAGING"
    trap - EXIT HUP INT TERM
    exec /usr/bin/open "$HOME/Applications/N2 Squad Studio.app"
fi
