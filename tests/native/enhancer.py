import base64
import fcntl
import importlib.util
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch


HOST = Path(__file__).resolve().parents[2] / "native/pdfmagic-enhancer-host.py"
spec = importlib.util.spec_from_file_location("enhancer_host", HOST)
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)


class NativeEnhancerTests(unittest.TestCase):
    def test_ollama_is_started_after_connection_refusal(self):
        events = []
        with patch.object(host, "ollama_ready", side_effect=[False, False, True]), \
             patch.object(host, "start_ollama", return_value=True) as start, \
             patch.object(host.time, "sleep"):
            host.ensure_ollama(events.append)
        start.assert_called_once_with()
        self.assertEqual(events, [{"type": "progress", "stage": "ollama"}])

    def test_reachable_ollama_is_reused(self):
        events = []
        with patch.object(host, "ollama_ready", return_value=True), \
             patch.object(host, "start_ollama") as start:
            host.ensure_ollama(events.append)
        start.assert_not_called()
        self.assertEqual(events, [])

    def test_review_reconnect_starts_ollama_and_keeps_reporting_pages(self):
        command = [sys.executable, "-u", "-c",
                   "print('PDF_MAGIC_OLLAMA_RETRY model'); print('Reviewed page 4/10')"]
        events = []
        with patch.object(host, "ollama_ready", side_effect=[False, True]), \
             patch.object(host, "start_ollama", return_value=True) as start:
            host.run_enhancer(command, False, report_progress=events.append)
        start.assert_called_once_with()
        self.assertEqual(events, [{"type": "progress", "stage": "review", "completed": 4, "total": 10}])

    def test_ocr_reports_the_total_and_each_completed_page(self):
        command = [sys.executable, "-u", "-c",
                   "print('PDF_MAGIC_PROGRESS ocr 104'); print('PDF_MAGIC_PROGRESS ocr 88/104')"]
        events = []
        host.run_enhancer(command, False, report_progress=events.append)
        self.assertEqual(events, [
            {"type": "progress", "stage": "ocr", "completed": 0, "total": 104},
            {"type": "progress", "stage": "ocr", "completed": 88, "total": 104},
        ])

    def test_disconnected_host_leaves_the_slot_held_until_its_enhancer_exits(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            ready = directory / "ready"
            finish = directory / "finish"
            owner_code = """
import runpy, sys
from pathlib import Path
host = runpy.run_path(sys.argv[1])
directory = Path(sys.argv[2])
def create(report, slot_fd):
    host['run_enhancer'](
        ['/bin/bash', '-c', 'touch "$1"; while [ "$SECONDS" -lt 10 ] && [ ! -f "$2" ]; do sleep .05; done',
         'enhancer', str(directory / 'ready'), str(directory / 'finish')],
        True, report_progress=report, slot_fd=slot_fd,
    )
host['serialized_enhancement'](create, lambda event: None, directory)
"""
            owner = subprocess.Popen([sys.executable, "-c", owner_code, str(HOST), folder])
            try:
                deadline = time.monotonic() + 5
                while not ready.exists() and time.monotonic() < deadline:
                    time.sleep(0.05)
                self.assertTrue(ready.exists())
                owner.terminate()
                owner.wait(timeout=5)
                with (directory / "enhancement-slot.lock").open("a") as slot:
                    with self.assertRaises(BlockingIOError):
                        fcntl.flock(slot, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                finish.touch()
                if owner.poll() is None:
                    owner.terminate()
                    owner.wait(timeout=5)
                with (directory / "enhancement-slot.lock").open("a") as slot:
                    deadline = time.monotonic() + 5
                    while True:
                        try:
                            fcntl.flock(slot, fcntl.LOCK_EX | fcntl.LOCK_NB)
                            break
                        except BlockingIOError:
                            if time.monotonic() >= deadline:
                                self.fail("the exiting enhancer did not release its slot")
                            time.sleep(0.05)

    def test_pause_controls_renew_and_release_the_job_lease(self):
        import os
        import threading
        import time
        with tempfile.TemporaryDirectory() as folder:
            lease = Path(folder) / "pause"
            reader, writer = os.pipe()
            stop = threading.Event()
            thread = threading.Thread(target=host.read_pause_controls, args=(reader, lease, stop))
            thread.start()
            def send(action):
                frame = json.dumps({"action": action}).encode()
                os.write(writer, struct.pack("<I", len(frame)) + frame)
            def wait_for(predicate):
                deadline = time.monotonic() + 3
                while not predicate() and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertTrue(predicate())
            try:
                send("enhance-pdf-pause")
                wait_for(lease.exists)
                send("enhance-pdf-resume")
                wait_for(lambda: not lease.exists())
                send("enhance-pdf-pause")
                wait_for(lease.exists)
                os.close(writer)
                writer = None
                thread.join(3)
                self.assertFalse(thread.is_alive())
                self.assertFalse(lease.exists())
            finally:
                stop.set()
                if writer is not None:
                    os.close(writer)
                thread.join(3)
                os.close(reader)

    def test_macos_starts_the_ollama_app(self):
        with patch.object(host.sys, "platform", "darwin"), \
             patch.object(host.subprocess, "run", return_value=subprocess.CompletedProcess([], 0)) as launch:
            self.assertTrue(host.start_ollama())
        self.assertEqual(launch.call_args.args[0], ["/usr/bin/open", "-g", "-a", "Ollama"])

    def test_cli_only_ollama_starts_on_the_review_endpoint(self):
        with patch.object(host.sys, "platform", "linux"), \
             patch.object(host.shutil, "which", return_value="/usr/bin/ollama"), \
             patch.object(host.subprocess, "Popen") as launch:
            self.assertTrue(host.start_ollama())
        self.assertEqual(launch.call_args.args[0], ["/usr/bin/ollama", "serve"])
        self.assertEqual(launch.call_args.kwargs["env"]["OLLAMA_HOST"], "127.0.0.1:11434")

    def test_missing_ollama_prompts_to_install_before_running_ocr(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder).resolve()
            source = directory / "scan.pdf"
            source.write_bytes(b"%PDF-1.7\n")
            (directory / "ocr-scanned-pdf.sh").touch()
            with patch.object(host, "load_config", return_value={"enhancer_dir": folder}), \
                 patch.object(host.Path, "home", return_value=directory), \
                 patch.object(host, "ollama_ready", return_value=False), \
                 patch.object(host, "start_ollama", return_value=False), \
                 patch.object(host, "run_enhancer") as run:
                with self.assertRaisesRegex(RuntimeError, r"Install Ollama from https://ollama\.com/download"):
                    host.enhance_pdf(source.as_uri(), source.as_uri())
            run.assert_not_called()
            self.assertFalse((directory / "scan-enhanced-ocr.pdf").exists())

    def test_duplicate_processes_share_progress_and_one_result(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            first = directory / "first.pdf"
            second = directory / "second.pdf"
            first.write_bytes(b"%PDF-1.7\nidentical document")
            second.write_bytes(first.read_bytes())
            bootstrap = f"""
import importlib.util, sys, time
from pathlib import Path
spec = importlib.util.spec_from_file_location('host', {str(HOST)!r})
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
directory = Path({folder!r})
def create(report, _slot_fd):
    with (directory / 'runs').open('a') as counter:
        counter.write('run\\n')
    report({{'type': 'progress', 'stage': 'review', 'completed': 1, 'total': 2}})
    (directory / 'started').touch()
    time.sleep(0.8)
    output = directory / 'enhanced.pdf'
    output.write_bytes(b'%PDF-1.7\\nenhanced output')
    return output
result = host.shared_enhancement(Path(sys.argv[1]), create, True, directory / 'jobs')
host.send_message({{'ok': True, 'outputUrl': result.as_uri()}})
"""
            owner = subprocess.Popen([sys.executable, "-c", bootstrap, str(first)], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            follower = None
            try:
                deadline = time.monotonic() + 5
                while not (directory / "started").exists():
                    if owner.poll() is not None or time.monotonic() > deadline:
                        self.fail("owner did not start")
                    time.sleep(0.01)
                follower = subprocess.Popen([sys.executable, "-c", bootstrap, str(second)], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                streams = [owner.communicate(timeout=5), follower.communicate(timeout=5)]
                self.assertEqual(owner.returncode, 0, streams[0][1])
                self.assertEqual(follower.returncode, 0, streams[1][1])
                self.assertEqual((directory / "runs").read_text(), "run\n")
                results = []
                for stdout, _ in streams:
                    frames = []
                    offset = 0
                    while offset < len(stdout):
                        length = struct.unpack("<I", stdout[offset:offset + 4])[0]
                        frames.append(json.loads(stdout[offset + 4:offset + 4 + length]))
                        offset += 4 + length
                    self.assertIn({"type": "progress", "stage": "review", "completed": 1, "total": 2}, frames)
                    results.append(frames[-1]["outputUrl"])
                self.assertEqual(results[0], results[1])
            finally:
                for process in [owner, follower]:
                    if process is not None and process.poll() is None:
                        process.kill()
                        process.communicate()

    def test_distinct_documents_queue_instead_of_running_in_parallel(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            first = directory / "first.pdf"
            second = directory / "second.pdf"
            first.write_bytes(b"%PDF-1.7\\nfirst document")
            second.write_bytes(b"%PDF-1.7\\nsecond document")
            bootstrap = f"""\nimport importlib.util, sys, time\nfrom pathlib import Path\nspec = importlib.util.spec_from_file_location('host', {str(HOST)!r})\nhost = importlib.util.module_from_spec(spec)\nspec.loader.exec_module(host)\ndirectory = Path({folder!r})\nsource = Path(sys.argv[1])\ndef create(report, _slot_fd):\n    name = source.stem\n    with (directory / 'timeline').open('a') as log:\n        log.write(f'start {{name}}\\n')\n    time.sleep(0.5)\n    output = directory / f'{{name}}-enhanced.pdf'\n    output.write_bytes(source.read_bytes() + b' enhanced')\n    with (directory / 'timeline').open('a') as log:\n        log.write(f'end {{name}}\\n')\n    return output\nresult = host.shared_enhancement(source, create, True, directory / 'jobs')\nhost.send_message({{'ok': True, 'outputUrl': result.as_uri()}})\n"""
            processes = [
                subprocess.Popen([sys.executable, "-c", bootstrap, str(source)], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                for source in (first, second)
            ]
            streams = [process.communicate(timeout=5) for process in processes]
            for process, stream in zip(processes, streams):
                self.assertEqual(process.returncode, 0, stream[1])
            timeline = (directory / "timeline").read_text().splitlines()
            self.assertEqual(len(timeline), 4)
            self.assertTrue(timeline[0].startswith("start "))
            self.assertTrue(timeline[1].startswith("end "))
            self.assertTrue(timeline[2].startswith("start "))
            self.assertTrue(timeline[3].startswith("end "))
            self.assertEqual(timeline[0][6:], timeline[1][4:])
            self.assertEqual(timeline[2][6:], timeline[3][4:])
            frames = []
            for stdout, _stderr in streams:
                offset = 0
                while offset < len(stdout):
                    length = struct.unpack("<I", stdout[offset:offset + 4])[0]
                    frames.append(json.loads(stdout[offset + 4:offset + 4 + length]))
                    offset += 4 + length
            self.assertIn({"type": "progress", "stage": "queued"}, frames)

    def test_completed_output_is_reused_and_hash_is_verified(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "scan.pdf"
            output = directory / "enhanced.pdf"
            source.write_bytes(b"original PDF")
            jobs = directory / "jobs"
            def create(report, _slot_fd):
                output.write_bytes(b"enhanced PDF")
                return output
            with patch.object(host, "send_message"):
                first = host.shared_enhancement(source, create, True, jobs)
                def unexpected(report, _slot_fd):
                    self.fail("a duplicate request started OCR")
                self.assertEqual(host.shared_enhancement(source, unexpected, True, jobs), first)
                self.assertEqual(host.shared_enhancement(output, unexpected, True, jobs), first)
                output.write_bytes(b"changed output")
                self.assertEqual(host.shared_enhancement(source, create, False, jobs), first)
                self.assertEqual(output.read_bytes(), b"enhanced PDF")

    def test_stale_job_can_retry_and_changed_input_starts_new_job(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "scan.pdf"
            output = directory / "enhanced.pdf"
            jobs = directory / "jobs"
            jobs.mkdir()
            source.write_bytes(b"first PDF")
            host.write_job(jobs / (host.document_hash(source) + ".json"), {"status": "running"})
            def create(report, _slot_fd):
                output.write_bytes(source.read_bytes() + b" enhanced")
                return output
            host.shared_enhancement(source, create, False, jobs)
            source.write_bytes(b"second PDF")
            host.shared_enhancement(source, create, False, jobs)
            self.assertEqual(output.read_bytes(), b"second PDF enhanced")

    def test_failed_job_releases_lock_and_can_retry(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "scan.pdf"
            source.write_bytes(b"PDF")
            def fail(report, _slot_fd):
                raise RuntimeError("OCR failed")
            with self.assertRaisesRegex(RuntimeError, "OCR failed"):
                host.shared_enhancement(source, fail, False, directory / "jobs")
            def succeed(report, _slot_fd):
                return source
            self.assertEqual(host.shared_enhancement(source, succeed, False, directory / "jobs"), source.resolve())

    def test_closed_tab_does_not_discard_shared_job(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "scan.pdf"
            source.write_bytes(b"PDF")
            def create(report, _slot_fd):
                report({"type": "progress", "stage": "review", "completed": 1, "total": 1})
                return source
            with patch.object(host, "send_message", side_effect=BrokenPipeError):
                self.assertEqual(host.shared_enhancement(source, create, True, directory / "jobs"), source.resolve())

    def test_progress_stream_contains_framed_updates_and_final_result(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder).resolve()
            source = directory / "scan.pdf"
            source.write_bytes(b"%PDF-1.7\n")
            (directory / "ocr-scanned-pdf.sh").write_text(
                'printf "PDF_MAGIC_PROGRESS ocr 2\\n"\n'
                'printf "PDF_MAGIC_PROGRESS review 2\\n"\n'
                'printf "Reviewed page 1/2\\nReviewed page 2/2\\n"\n'
                'printf "PDF_MAGIC_PROGRESS finalizing\\n"\n'
                'cp "$1" "$2"\n'
            )
            bootstrap = f"""
import importlib.util
spec = importlib.util.spec_from_file_location('host', {str(HOST)!r})
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
host.load_config = lambda: {{'enhancer_dir': {folder!r}}}
host.ollama_ready = lambda: True
host.Path.home = lambda: host.Path({folder!r})
host.stamp_source_url = lambda *_: None
raise SystemExit(host.main())
"""
            message = json.dumps({"action": "enhance-pdf", "sourceUrl": source.as_uri(),
                                  "referenceUrl": "https://example.com/scan.pdf", "progress": True}).encode()
            result = subprocess.run([sys.executable, "-c", bootstrap],
                                    input=struct.pack("<I", len(message)) + message,
                                    capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            frames = []
            offset = 0
            while offset < len(result.stdout):
                length = struct.unpack("<I", result.stdout[offset:offset + 4])[0]
                frames.append(json.loads(result.stdout[offset + 4:offset + 4 + length]))
                offset += 4 + length
            self.assertEqual(offset, len(result.stdout))
            self.assertEqual(frames[0], {"type": "progress", "stage": "ocr", "completed": 0, "total": 2})
            self.assertIn({"type": "progress", "stage": "review", "completed": 1, "total": 2}, frames)
            self.assertTrue(frames[-1]["ok"])
            self.assertTrue(frames[-1]["outputUrl"].endswith("scan-enhanced-ocr.pdf"))

    def test_uploaded_pdf_uses_browser_bytes_without_http_download(self):
        data = b"%PDF-1.7\nloaded browser data"
        messages = [
            {"action": "enhance-pdf-chunk", "data": base64.b64encode(data).decode()},
            {"action": "enhance-pdf-finish"},
        ]
        def enhance(source_url, reference_url, uploaded_path, enhancement_mode="deep"):
            self.assertEqual(uploaded_path.read_bytes(), data)
            self.assertEqual(source_url, "https://www.sec.gov/example.pdf")
            self.assertEqual(reference_url, source_url)
            self.assertEqual(enhancement_mode, "deep")
            return Path("/tmp/enhanced.pdf")
        with patch.object(host, "read_message", side_effect=messages), \
             patch.object(host, "send_message") as send, \
             patch.object(host, "enhance_pdf", side_effect=enhance), \
             patch.object(host, "urlopen", side_effect=AssertionError("must not download")):
            result = host.enhance_uploaded_pdf({
                "sourceUrl": "https://www.sec.gov/example.pdf",
                "referenceUrl": "https://www.sec.gov/example.pdf",
                "byteLength": len(data),
            })
            self.assertEqual(result, Path("/tmp/enhanced.pdf"))
            self.assertEqual(send.call_count, 2)

    def test_incomplete_upload_does_not_run_ocr(self):
        with patch.object(host, "read_message", return_value={"action": "enhance-pdf-finish"}), \
             patch.object(host, "send_message"), \
             patch.object(host, "enhance_pdf") as enhance:
            with self.assertRaisesRegex(ValueError, "incomplete PDF upload"):
                host.enhance_uploaded_pdf({
                    "sourceUrl": "https://example.com/scan.pdf",
                    "referenceUrl": "https://example.com/scan.pdf",
                    "byteLength": 10,
                })
            enhance.assert_not_called()

    def test_ollama_model_discovery_and_pull(self):
        from io import BytesIO
        with patch.object(host, "urlopen", return_value=BytesIO(b'{"models":[{"name":"vision:latest"},{"name":"vision:latest"},{"name":"other:7b"}]}')) as request:
            result = host.ollama_models()
        self.assertEqual(result["models"], ["other:7b", "vision:latest"])
        self.assertEqual(result["defaultExtractModel"], "PaddlePaddle/PaddleOCR-VL-1.8")
        self.assertEqual(result["defaultReviewModel"], "gemma4:26b")
        self.assertEqual(result["defaultAdvancedReviewModel"], "gemma4:31b")
        request.assert_called_once_with("http://127.0.0.1:11434/api/tags", timeout=8)
        stream = BytesIO(b'{"status":"downloading","completed":1,"total":2}\n{"status":"success"}\n')
        with patch.object(host, "urlopen", return_value=stream) as request, patch.object(host, "send_message") as send:
            host.pull_ollama_model("vision:latest")
        self.assertEqual(request.call_args.args[0].full_url, "http://127.0.0.1:11434/api/pull")
        self.assertEqual(json.loads(request.call_args.args[0].data), {"model": "vision:latest", "stream": True})
        self.assertEqual(send.call_args_list[0].args[0]["completed"], 1)

    def test_performance_profile_is_forwarded_and_validated(self):
        self.assertEqual(host.selected_models({"performanceProfile": "balanced"}), {"performance": "balanced"})
        with self.assertRaisesRegex(ValueError, "performance profile"):
            host.selected_models({"performanceProfile": "invalid"})

    def test_performance_profile_reaches_subprocess(self):
        with patch.object(host.subprocess, "run", return_value=subprocess.CompletedProcess([], 0)) as run:
            host.run_enhancer(["test"], False, performance="balanced")
        self.assertEqual(run.call_args.kwargs["env"]["PDF_MAGIC_PERFORMANCE"], "balanced")

    def test_selected_models_are_forwarded_and_validated(self):
        self.assertEqual(host.enhancement_options("deep", "vision:latest", "other:7b"),
                         ["--force-ocr", "--ai-review", "--extract-model", "vision:latest",
                          "--review-model", "other:7b"])
        self.assertEqual(host.selected_models({"reviewModel": "other:7b"}), {"review_model": "other:7b"})
        selected = host.selected_models({"extractModel": "vision:latest", "reviewModel": "other:7b",
                                         "advancedReviewModel": "advanced:latest"})
        self.assertEqual(selected, {"extract_model": "vision:latest", "review_model": "other:7b",
                                    "advanced_review_model": "advanced:latest"})
        self.assertEqual(host.enhancement_options("deep", **selected),
                         ["--force-ocr", "--ai-review", "--extract-model", "vision:latest",
                          "--review-model", "other:7b", "--advanced-review-model", "advanced:latest"])
        with self.assertRaises(ValueError):
            host.selected_models({"advancedReviewModel": "--force-ocr"})
        with self.assertRaisesRegex(ValueError, "different"):
            host.enhancement_options("deep", review_model="other:7b", advanced_review_model="other:7b")
        with self.assertRaises(ValueError):
            host.selected_models({"reviewModel": "--force-ocr"})

    def test_model_selection_changes_shared_cache_identity(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "source.pdf"
            source.write_bytes(b"source")
            calls = []
            def create(report, _slot_fd):
                calls.append(len(calls))
                output = directory / f"output-{len(calls)}.pdf"
                output.write_bytes(f"enhanced {len(calls)}".encode())
                return output
            first = host.shared_enhancement(source, create, False, directory / "jobs", "model-a")
            self.assertEqual(host.shared_enhancement(source, create, False, directory / "jobs", "model-a"), first)
            self.assertNotEqual(host.shared_enhancement(source, create, False, directory / "jobs", "model-b"), first)
            self.assertEqual(len(calls), 2)

    def test_all_enhancement_modes_reread_text_with_ai(self):
        expected = ["--force-ocr", "--ai-review", "--extract-model", "PaddlePaddle/PaddleOCR-VL-1.8"]
        self.assertEqual(host.enhancement_options("deep"), expected)
        self.assertEqual(host.enhancement_options("light"), expected)
        with self.assertRaisesRegex(ValueError, "unsupported enhancement mode"):
            host.enhancement_options("unknown")

    def test_noisy_ocr_preserves_native_response_frame(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder).resolve()
            source = directory / "scan.pdf"
            source.write_bytes(b"test PDF")
            (directory / "ocr-scanned-pdf.sh").write_text(
                '[ "$3" = "--force-ocr" ] && [ "$4" = "--ai-review" ] || exit 2\n'
                'printf "OCR progress on stdout\\n"\ncp "$1" "$2"\n'
            )
            bootstrap = f"""
import importlib.util
spec = importlib.util.spec_from_file_location('host', {str(HOST)!r})
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
host.load_config = lambda: {{'enhancer_dir': {folder!r}}}
host.ollama_ready = lambda: True
host.Path.home = lambda: host.Path({folder!r})
host.stamp_source_url = lambda *_: None
raise SystemExit(host.main())
"""
            message = json.dumps({
                "action": "enhance-pdf",
                "sourceUrl": source.as_uri(),
                "referenceUrl": "https://example.com/scan.pdf",
            }).encode()
            result = subprocess.run(
                [sys.executable, "-c", bootstrap],
                input=struct.pack("<I", len(message)) + message,
                capture_output=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            length = struct.unpack("<I", result.stdout[:4])[0]
            self.assertEqual(len(result.stdout), length + 4)
            response = json.loads(result.stdout[4:])
            self.assertTrue(response["ok"])
            self.assertEqual(response["outputUrl"], (directory / "scan-enhanced-ocr.pdf").as_uri())
            self.assertIn(b"OCR progress on stdout", result.stderr)

    def test_ocr_failure_reports_the_underlying_reason(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            (directory / "ocr-scanned-pdf.sh").write_text('echo "This PDF is digitally signed." >&2\nexit 3\n')
            source = directory / "scan.pdf"
            source.write_bytes(b"%PDF-1.7")
            with patch.object(host, "load_config", return_value={"enhancer_dir": folder}), \
                 patch.object(host, "ollama_ready", return_value=True), \
                 patch.object(host, "input_from_url", return_value=(source, True)), \
                 patch.object(host.Path, "home", return_value=directory):
                with self.assertRaisesRegex(RuntimeError, "digitally signed"):
                    host.enhance_pdf(source.as_uri(), "https://example.com/scan.pdf")

    def test_web_copy_finishes_in_application_data(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder).resolve()
            source = directory / "uploaded.pdf"
            source.write_bytes(b"%PDF-1.7\nloaded data")
            (directory / "ocr-scanned-pdf.sh").write_text('cp "$1" "$2"\n')
            with patch.object(host, "load_config", return_value={"enhancer_dir": folder}), \
                 patch.object(host, "ollama_ready", return_value=True), \
                 patch.object(host.Path, "home", return_value=directory), \
                 patch.object(host.sys, "platform", "darwin"), \
                 patch.object(host, "stamp_source_url"), \
                 patch.object(host, "urlopen", side_effect=AssertionError("must not download")):
                result = host.enhance_pdf(
                    "https://www.sec.gov/source.pdf", "https://www.sec.gov/source.pdf",
                    uploaded_path=source,
                )
                self.assertEqual(result, directory / "Library/Application Support/PDF Magic/Enhanced/source-enhanced-ocr.pdf")
                self.assertEqual(result.read_bytes(), source.read_bytes())

    def test_uploaded_local_copy_prefers_source_folder_and_stages_when_denied(self):
        for denied in (False, True):
            with self.subTest(denied=denied), tempfile.TemporaryDirectory() as folder:
                directory = Path(folder).resolve()
                source_folder = directory / "Desktop"
                source_folder.mkdir()
                source = source_folder / "scan.pdf"
                uploaded = directory / "uploaded.pdf"
                uploaded.write_bytes(b"%PDF-1.7\nloaded data")
                (directory / "ocr-scanned-pdf.sh").write_text('cp "$1" "$2"\n')
                named_temporary_file = tempfile.NamedTemporaryFile

                def create_temporary_file(*args, **kwargs):
                    if denied and kwargs.get("dir") == source_folder:
                        raise PermissionError("Desktop access denied")
                    return named_temporary_file(*args, **kwargs)

                with patch.object(host, "load_config", return_value={"enhancer_dir": folder}), \
                     patch.object(host, "ollama_ready", return_value=True), \
                     patch.object(host.Path, "home", return_value=directory), \
                     patch.object(host.sys, "platform", "darwin"), \
                     patch.object(host, "stamp_source_url"), \
                     patch.object(host.tempfile, "NamedTemporaryFile", side_effect=create_temporary_file):
                    result = host.enhance_pdf(source.as_uri(), source.as_uri(), uploaded_path=uploaded)

                expected_folder = directory / "Library/Application Support/PDF Magic/Enhanced" if denied else source_folder
                self.assertEqual(result, expected_folder / "scan-enhanced-ocr.pdf")
                self.assertEqual(result.read_bytes(), uploaded.read_bytes())

    def test_metadata_and_qpdf_logs_use_stderr(self):
        with patch.object(host, "pikepdf_python", return_value=["python3"]), \
             patch.object(host.shutil, "which", return_value="qpdf"), \
             patch.object(host.subprocess, "run") as run:
            host.stamp_source_url(Path("enhanced.pdf"), "https://example.com/scan.pdf")
            self.assertEqual(run.call_count, 2)
            for call in run.call_args_list:
                self.assertIs(call.kwargs["stdout"], sys.stderr)

    def test_old_pipeline_result_is_not_reused(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "enhanced.pdf"
            output.write_bytes(b"old enhanced PDF")
            state = {"status": "complete", "output": str(output),
                     "outputHash": host.document_hash(output),
                     "pipelineVersion": host.PIPELINE_VERSION - 1}
            self.assertIsNone(host.completed_output(state))

    def test_stamp_preserves_web_href_for_reenhanced_local_copy(self):
        try:
            import pikepdf
        except ImportError:
            self.skipTest("pikepdf unavailable in this Python environment")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "enhanced.pdf"
            href = "https://example.com/original.pdf?x=1&y=2"
            pikepdf.models.PdfMetadata.register_xml_namespace("https://pdfmagic.org/ns/1.0/", "pdfmagic")
            with pikepdf.Pdf.new() as pdf:
                pdf.add_blank_page()
                pdf.docinfo.Producer = "PDF Magic Enhancer"
                with pdf.open_metadata(set_pikepdf_as_editor=False, update_docinfo=False) as metadata:
                    metadata["pdfmagic:href"] = href
                pdf.save(path)
            with patch.object(host.sys, "argv", [str(HOST), "--stamp", str(path), path.as_uri()]):
                self.assertEqual(host.stamp_mode(), 0)
            with pikepdf.open(path) as pdf:
                self.assertEqual(str(pdf.docinfo.Producer), "PDF Magic Enhancer")
                with pdf.open_metadata(set_pikepdf_as_editor=False, update_docinfo=False) as metadata:
                    self.assertEqual(metadata["pdfmagic:href"], href)


if __name__ == "__main__":
    unittest.main()
