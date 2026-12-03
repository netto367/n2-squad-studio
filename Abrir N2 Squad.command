#!/bin/sh
set -eu
APP_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
INSTALLED_APP="$HOME/Applications/N2 Squad Studio.app"
if [ ! -d "$INSTALLED_APP" ]; then
    printf 'App não instalado em: %s\n' "$INSTALLED_APP" >&2
    printf 'Instale o pacote assinado antes de usar este atalho.\n' >&2
    exit 1
fi
exec /usr/bin/open "$INSTALLED_APP"
