"""Regression coverage for the browser native-host / enhancer CLI boundary."""

import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


HOST_PATH = Path(__file__).resolve().parents[2] / "native" / "pdfmagic-enhancer-host.py"
SPEC = importlib.util.spec_from_file_location("pdfmagic_enhancer_host", HOST_PATH)
host = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(host)


class EnhancerCliTest(unittest.TestCase):
    def test_light_enhancement_uses_only_supported_ocr_arguments(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory).resolve()
            enhancer_dir = folder / "enhancer"
            enhancer_dir.mkdir()
            (enhancer_dir / "ocr-scanned-pdf.sh").touch()
            executable = enhancer_dir / "ocr" / "scan.sh"
            executable.parent.mkdir()
            executable.write_text("#!/usr/bin/env bash\n")
            input_file = folder / "input.pdf"
            input_file.write_bytes(b"%PDF-1.7\n")
            output_file = folder / "output.pdf"
            calls = []
            def capture_command(command, progress, report_progress=None, *, checkpoint=None, performance, slot_fd):
                self.assertEqual(performance, "background")
                calls.append(command)

            with (
                patch.object(host, "load_config", return_value={"enhancer_dir": str(enhancer_dir)}),
                patch.object(host, "ollama_ready", return_value=True),
                patch.object(host, "unique_output", return_value=output_file),
                patch.object(host, "run_enhancer", side_effect=capture_command),
                patch.object(host, "rename_for_ocr_title", side_effect=lambda path: path),
                patch.object(host, "stamp_source_url") as stamp,
                patch.object(host, "shared_enhancement", side_effect=lambda source, create, progress, output, **kwargs: create(lambda report: None, 123)),
            ):
                result = host.enhance_pdf(
                    "https://example.org/document.pdf",
                    "https://example.org/document.pdf",
                    uploaded_path=input_file,
                    enhancement_mode="light",
                    review_model="gemma4:26b",
                    advanced_review_model="custom:latest",
                )
            self.assertEqual(result, output_file)
            self.assertEqual(calls, [[
                "/bin/bash", str(executable), str(input_file), str(output_file), "--force-ocr", "--ai-review",
                "--extract-model", "PaddlePaddle/PaddleOCR-VL-1.8",
                "--review-model", "gemma4:26b", "--advanced-review-model", "custom:latest",
            ]])
            stamp.assert_called_once_with(output_file, "https://example.org/document.pdf")


if __name__ == "__main__":
    unittest.main()
