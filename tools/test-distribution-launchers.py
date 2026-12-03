#!/usr/bin/env python3
"""Self-check that distribution entry points preserve the signed TCC identity."""
import os
from pathlib import Path
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class DistributionLauncherTests(unittest.TestCase):
    def test_open_shortcut_only_opens_stable_install(self):
        script = (ROOT / 'Abrir N2 Squad.command').read_text()
        self.assertIn('$HOME/Applications/N2 Squad Studio.app', script)
        self.assertIn('/usr/bin/open "$INSTALLED_APP"', script)
        self.assertNotIn('package.py', script)
        self.assertNotIn('/dist/', script)

    def test_build_requires_certificate_and_installs_extracted_zip(self):
        script = (ROOT / 'script/build_and_run.sh').read_text()
        self.assertIn('N2_SIGNING_IDENTITY', script)
        self.assertIn('/usr/bin/ditto -x -k "$PACKAGE" "$STAGING"', script)
        self.assertIn('Instalar N2 Squad Studio.command', script)
        self.assertIn('/usr/bin/open "$HOME/Applications/N2 Squad Studio.app"', script)
        self.assertNotIn('open -n', script)
        self.assertNotIn('pkill', script)
        self.assertIn('pgrep -f "$HOME/Applications/N2 Squad Studio.app/Contents/MacOS/n2-studio"', script)

    def test_raw_cargo_run_is_blocked(self):
        script = (ROOT / 'build.sh').read_text()
        self.assertIn('if [ "${1:-}" = "run" ]; then', script)
        self.assertIn('exec "$CARGO_BIN" "$@"', script)
        self.assertLess(script.index('if [ "${1:-}" = "run" ]; then'),
                        script.index('exec "$CARGO_BIN" "$@"'))

    def test_packager_rejects_missing_or_adhoc_identity(self):
        for identity in (None, '-'):
            env = os.environ.copy()
            if identity is None:
                env.pop('N2_SIGNING_IDENTITY', None)
            else:
                env['N2_SIGNING_IDENTITY'] = identity
            result = subprocess.run(
                ['python3', str(ROOT / 'package.py')], cwd=ROOT, env=env,
                capture_output=True, text=True,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('assinatura ad hoc não preserva', result.stderr)


if __name__ == '__main__':
    unittest.main()
