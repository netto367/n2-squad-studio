import importlib.util
from pathlib import Path
import tempfile
import unittest

CHECKER = Path(__file__).with_name("check-distribution-assets.py")
SPEC = importlib.util.spec_from_file_location("distribution_assets", CHECKER)
CHECK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECK)


class DistributionAssetTests(unittest.TestCase):
    def test_clean_bundle_keeps_dependency_license_attribution(self):
        with tempfile.TemporaryDirectory() as directory:
            bundle = Path(directory) / "Studio.app"
            license_file = bundle / "Contents/Resources/licenses/NOTICE.md"
            license_file.parent.mkdir(parents=True)
            license_file.write_text("Copyright contributors. Third-party dependency notices.")
            self.assertEqual(list(CHECK.findings(bundle)), [])

    def test_detects_product_reference_in_binary_bytes(self):
        with tempfile.TemporaryDirectory() as directory:
            bundle = Path(directory) / "Studio.app"
            binary = bundle / "Contents/MacOS/studio"
            binary.parent.mkdir(parents=True)
            binary.write_bytes(b"\x00Loom\x00")
            self.assertEqual(list(CHECK.findings(bundle)), [(Path("Contents/MacOS/studio"), "referência ao produto Loom")])

    def test_detects_absolute_user_build_path(self):
        with tempfile.TemporaryDirectory() as directory:
            bundle = Path(directory) / "Studio.app"
            resource = bundle / "Contents/Resources/config"
            resource.parent.mkdir(parents=True)
            resource.write_bytes(b"prefix /Users/example/work/project/src/main.rs suffix")
            self.assertEqual(list(CHECK.findings(bundle)), [(Path("Contents/Resources/config"), "caminho pessoal de build")])

    def test_requires_a_bundle_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(ValueError):
                list(CHECK.findings(Path(directory) / "missing.app"))


if __name__ == "__main__":
    unittest.main()
