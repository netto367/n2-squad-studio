#!/usr/bin/env python3
"""Reject source-product references and developer paths in a staged app bundle."""
from pathlib import Path
import re
import sys

PRODUCT_REFERENCE = re.compile(rb"(?<![A-Za-z0-9])loom(?![A-Za-z0-9])", re.IGNORECASE)
PERSONAL_PATH = re.compile(rb"/Users/[^/\\\s\x00\"'<>]+/")


def findings(bundle):
    bundle = Path(bundle)
    if not bundle.is_dir():
        raise ValueError(f"Bundle inexistente ou inválido: {bundle}")
    for path in sorted(bundle.rglob("*")):
        if path.is_symlink() or not path.is_file():
            continue
        try:
            data = path.read_bytes()
        except OSError as error:
            raise ValueError(f"Não foi possível ler recurso: {path.relative_to(bundle)}") from error
        relative = path.relative_to(bundle)
        if PRODUCT_REFERENCE.search(data):
            yield relative, "referência ao produto Loom"
        if PERSONAL_PATH.search(data):
            yield relative, "caminho pessoal de build"


def main():
    if len(sys.argv) not in (2, 3):
        raise SystemExit("Uso: check-distribution-assets.py /caminho/ao/App.app [raiz-do-projeto]")
    try:
        issues = list(findings(sys.argv[1]))
    except ValueError as error:
        raise SystemExit(str(error)) from error
    if issues:
        for path, reason in issues:
            print(f"{path}: {reason}", file=sys.stderr)
        raise SystemExit(f"Distribuição bloqueada: {len(issues)} ocorrência(s).")
    print("Recursos e binários sem referências ao Loom ou caminhos pessoais de build.")


if __name__ == "__main__":
    main()
