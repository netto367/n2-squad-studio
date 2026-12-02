#!/bin/sh
# Keep the build toolchain and downloaded crates inside this project.
set -eu
APP_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ "${1:-}" = "run" ]; then
    printf '%s\n' 'A execução Cargo direta não preserva a identidade TCC. Use Abrir N2 Squad.command para abrir o app instalado ou N2_SIGNING_IDENTITY="Apple Development: NOME (TEAMID)" ./script/build_and_run.sh para compilar, instalar e abrir uma versão assinada.' >&2
    exit 2
fi
TOOLS_DIR="$APP_DIR/.build-tools"
LOCAL_CARGO_HOME="$TOOLS_DIR/cargo"

if [ -x "$LOCAL_CARGO_HOME/bin/cargo" ]; then
    export CARGO_HOME="$LOCAL_CARGO_HOME"
    export RUSTUP_HOME="$TOOLS_DIR/rustup"
    CARGO_BIN="$CARGO_HOME/bin/cargo"
elif command -v cargo >/dev/null 2>&1; then
    CARGO_BIN=$(command -v cargo)
elif [ -x "$HOME/.cargo/bin/cargo" ]; then
    CARGO_BIN="$HOME/.cargo/bin/cargo"
else
    export CARGO_HOME="$LOCAL_CARGO_HOME"
    export RUSTUP_HOME="$TOOLS_DIR/rustup"
    mkdir -p "$TOOLS_DIR"
    printf '%s\n' 'Cargo is missing. Installing Rust locally in app/.build-tools/…'
    if ! curl --proto '=https' --tlsv1.2 --fail --location \
        --connect-timeout 15 --max-time 120 \
        https://sh.rustup.rs -o "$TOOLS_DIR/rustup-init.sh"; then
        printf '%s\n' 'Build blocked: cannot download Rust. Restore network access, then rerun app/build.sh.' >&2
        exit 1
    fi
    sh "$TOOLS_DIR/rustup-init.sh" -y --no-modify-path --profile minimal --default-toolchain stable
    CARGO_BIN="$CARGO_HOME/bin/cargo"
fi

export PATH="$(dirname -- "$CARGO_BIN"):$PATH"
CARGO_ENCODED_RUSTFLAGS=$(python3 -c 'import os,shlex,sys; value=os.environ.get("CARGO_ENCODED_RUSTFLAGS"); flags=value.split("\x1f") if value else shlex.split(os.environ.get("RUSTFLAGS", "")); flags.append("--remap-path-prefix=" + sys.argv[1] + "=/n2-studio"); print("\x1f".join(flags), end="")' "$APP_DIR")
export CARGO_ENCODED_RUSTFLAGS
cd "$APP_DIR"
if [ "${1:-}" = "--with-toolchain" ]; then
    shift
    if [ "$#" -eq 0 ]; then
        printf '%s\n' 'Usage: build.sh --with-toolchain COMMAND [ARGUMENTS...]' >&2
        exit 2
    fi
    # Start external build tools with the same environment as Cargo. This does
    # not change an already-running parent application's environment.
    exec "$@"
fi
if [ "$#" -eq 0 ]; then
    set -- build
fi
exec "$CARGO_BIN" "$@"
