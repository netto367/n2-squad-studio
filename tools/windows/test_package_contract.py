from pathlib import Path
import unittest


SCRIPT = (Path(__file__).with_name("package-windows.ps1")).read_text()


class WindowsPackageContractTests(unittest.TestCase):
    def test_missing_native_helpers_and_ffmpeg_block_packaging(self):
        for asset in (
            "native\\bin\\windows\\n2-capture.exe",
            "native\\bin\\windows\\n2-cloud.exe",
            "tools\\windows\\ffmpeg\\ffmpeg.exe",
            "tools\\windows\\ffmpeg\\ffprobe.exe",
            "tools\\windows\\ffmpeg\\LICENSE.txt",
        ):
            with self.subTest(asset=asset):
                self.assertIn(asset, SCRIPT)
        self.assertIn("throw \"Empacotamento Windows recusado", SCRIPT)

    def test_capture_and_credential_smoke_tests_precede_release_build(self):
        capture_test = Path(__file__).with_name("test-capture-protocol.ps1").read_text()
        cloud_test = Path(__file__).with_name("test-cloud-protocol.ps1").read_text()
        self.assertIn("--sources", capture_test)
        self.assertIn("--devices", capture_test)
        self.assertIn('"action":"local_test"', cloud_test)
        self.assertNotIn("--self-test", SCRIPT)
        self.assertLess(SCRIPT.index("& $captureTest"), SCRIPT.index("cargo.Source build"))
        self.assertLess(SCRIPT.index("& $cloudTest"), SCRIPT.index("cargo.Source build"))

    def test_application_smoke_test_is_optional_and_real(self):
        smoke = Path(__file__).with_name("test-app-startup.ps1").read_text()
        self.assertIn("MainWindowHandle", smoke)
        self.assertIn("CloseMainWindow", smoke)
        self.assertIn("N2_STUDIO_TEST_ROOT", smoke)
        self.assertIn("Test-Path -LiteralPath $appSmoke", SCRIPT)

    def test_installer_is_built_from_staged_files(self):
        iss = Path(__file__).with_name("N2Studio.iss").read_text()
        for value in ("N2 Squad Studio.exe", "n2-capture.exe", "n2-cloud.exe", "FFmpeg-LICENSE.txt"):
            with self.subTest(value=value):
                self.assertIn(value, SCRIPT if value != "N2 Squad Studio.exe" else iss)
        self.assertIn("ISCC.exe", SCRIPT)
        self.assertIn("[UninstallDelete]", iss)
        self.assertIn("cargo.Source check", SCRIPT)
        self.assertIn("cargo.Source test", SCRIPT)


if __name__ == "__main__":
    unittest.main()
