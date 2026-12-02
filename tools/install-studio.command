#!/bin/sh
# Install a verified bundle outside synced folders; never touch the video library.
set -eu
SOURCE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SOURCE_APP="$SOURCE_DIR/N2 Squad Studio.app"
DESTINATION="$HOME/Applications/N2 Squad Studio.app"
if [ "${1:-}" = "--destination" ] && [ "$#" -eq 2 ]; then
    DESTINATION="$2"
elif [ "$#" -ne 0 ]; then
    printf '%s\n' 'Uso: Instalar N2 Squad Studio.command [--destination /caminho/N2 Squad Studio.app]' >&2
    exit 2
fi
if [ ! -d "$SOURCE_APP" ] || [ -L "$SOURCE_APP" ] || [ -L "$DESTINATION" ]; then
    printf '%s\n' 'Pacote ausente ou destino inválido. Extraia o ZIP completo antes de instalar.' >&2
    exit 1
fi
if [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$SOURCE_APP/Contents/Info.plist")" != 'app.n2squad.studio' ]; then
    printf '%s\n' 'O pacote não é N² Squad Studio.' >&2
    exit 1
fi
if /usr/bin/pgrep -f "$DESTINATION/Contents/MacOS/n2-studio" >/dev/null 2>&1; then
    printf '%s\n' 'Feche o N² Squad Studio instalado e execute o instalador novamente.' >&2
    exit 1
fi
PARENT=$(dirname -- "$DESTINATION")
mkdir -p "$PARENT"
STAGING=$(/usr/bin/mktemp -d "$PARENT/.n2-install-XXXXXX")
trap 'rm -rf "$STAGING"' EXIT HUP INT TERM
/usr/bin/ditto --rsrc --extattr --acl --qtn "$SOURCE_APP" "$STAGING/N2 Squad Studio.app"
# Remove only Finder metadata; preserve quarantine and all security attributes.
for ATTRIBUTE in com.apple.ResourceFork com.apple.FinderInfo; do
    /usr/bin/xattr -drs "$ATTRIBUTE" "$STAGING/N2 Squad Studio.app" 2>/dev/null || :
done
/usr/bin/codesign --verify --deep --strict "$STAGING/N2 Squad Studio.app"
BACKUP=''
if [ -e "$DESTINATION" ]; then
    BACKUP="$DESTINATION.previous-$(date +%Y%m%d-%H%M%S)-$$"
    mv "$DESTINATION" "$BACKUP"
fi
if ! mv "$STAGING/N2 Squad Studio.app" "$DESTINATION"; then
    if [ -n "$BACKUP" ]; then mv "$BACKUP" "$DESTINATION"; fi
    exit 1
fi
printf 'Instalado em: %s\n' "$DESTINATION"
if [ -n "$BACKUP" ]; then printf 'Versão anterior preservada em: %s\n' "$BACKUP"; fi
printf '%s\n' 'Abra o app pelo Finder. Seus vídeos e configurações foram preservados.'
