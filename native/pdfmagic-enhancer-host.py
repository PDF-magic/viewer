#!/usr/bin/env python3
"""Chrome native-messaging bridge for PDF-magic/enhancer."""

from __future__ import annotations

import base64
from collections import deque
from contextlib import closing
import fcntl
import hashlib
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, HTTPServer
import ipaddress
import json
import os
from pathlib import Path
import re
import select
import secrets
import socket
from socketserver import TCPServer
import shlex
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import unquote, urlparse
from urllib.request import Request, urlopen

PIPELINE_VERSION = 6
OLLAMA_API = "http://127.0.0.1:11434/api"
DEFAULT_EXTRACT_MODEL = "PaddlePaddle/PaddleOCR-VL-1.8"
DEFAULT_REVIEW_MODEL = "gemma4:26b"
DEFAULT_ADVANCED_REVIEW_MODEL = "gemma4:31b"

HOST_CONFIG = Path.home() / ".config" / "pdf-magic" / "enhancer-host.json"
OLLAMA_HOST = "127.0.0.1:11434"
OLLAMA_STARTUP_TIMEOUT = 20


def ollama_ready() -> bool:
    try:
        with closing(HTTPConnection(OLLAMA_HOST, timeout=1)) as connection:
            connection.request("GET", "/api/version")
            response = connection.getresponse()
            if response.status == 200:
                version = json.loads(response.read(4096))
                if isinstance(version, dict) and version.get("version"):
                    return True
    except ConnectionRefusedError:
        return False
    except (OSError, HTTPException, ValueError):
        pass
    raise RuntimeError(f"Ollama did not respond at {OLLAMA_HOST}. Check that the local Ollama service is running, then retry Enhance PDF.")


def start_ollama() -> bool:
    if sys.platform == "darwin":
        result = subprocess.run(
            ["/usr/bin/open", "-g", "-a", "Ollama"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5,
        )
        if result.returncode == 0:
            return True

    executable = shutil.which("ollama")
    if executable is None:
        return False
    subprocess.Popen(
        [executable, "serve"], env={**os.environ, "OLLAMA_HOST": OLLAMA_HOST},
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    return True


def ensure_ollama(report) -> None:
    if ollama_ready():
        return
    report({"type": "progress", "stage": "ollama"})
    try:
        started = start_ollama()
    except (OSError, subprocess.TimeoutExpired) as error:
        raise RuntimeError("Could not start Ollama. Open Ollama or run `ollama serve`, then retry Enhance PDF.") from error
    if not started:
        raise RuntimeError("Install Ollama from https://ollama.com/download, start it, then retry Enhance PDF.")

    deadline = time.monotonic() + OLLAMA_STARTUP_TIMEOUT
    while time.monotonic() < deadline:
        if ollama_ready():
            return
        time.sleep(0.25)
    raise RuntimeError(f"Ollama did not become ready at {OLLAMA_HOST}. Open Ollama or run `ollama serve`, then retry Enhance PDF.")


def document_hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_job(path: Path) -> dict[str, object]:
    try:
        value = json.loads(path.read_text())
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def write_job(path: Path, state: dict[str, object]) -> None:
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as output:
        temporary = Path(output.name)
        json.dump(state, output)
    try:
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def completed_output(state: dict[str, object]) -> Path | None:
    if state.get("pipelineVersion") != PIPELINE_VERSION or state.get("status") != "complete" or not isinstance(state.get("output"), str):
        return None
    output = Path(state["output"])
    try:
        if output.is_file() and document_hash(output) == state.get("outputHash"):
            return output
    except OSError:
        pass
    return None


def serialized_enhancement(create, report, directory: Path) -> Path:
    """Allow only one memory-intensive enhancement pipeline to run at a time."""
    queued = False
    with (directory / "enhancement-slot.lock").open("a") as slot:
        while True:
            try:
                fcntl.flock(slot, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if not queued:
                    report({"type": "progress", "stage": "queued"})
                    queued = True
                time.sleep(0.25)
        try:
            return create(report, slot.fileno())
        finally:
            fcntl.flock(slot, fcntl.LOCK_UN)


def shared_enhancement(
    input_path: Path, create, progress: bool, directory: Path, cache_key: str = "", *, input_hash: str | None = None, after_save=None,
) -> Path:
    """Serialize owners by input bytes and let duplicate hosts follow their job."""
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    def identity_for(digest: str) -> str:
        return hashlib.sha256(f"{digest}:{cache_key}".encode()).hexdigest() if cache_key else digest

    input_hash = input_hash or document_hash(input_path)
    identity = identity_for(input_hash)
    state_path = directory / f"{identity}.json"
    waited = False
    last_event = None

    def notify(event):
        if progress:
            try:
                send_message(event)
            except BrokenPipeError:
                # Closing the initiating tab must not discard a shared job.
                pass

    with (directory / f"{identity}.lock").open("a") as lock:
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                waited = True
                event = read_job(state_path).get("progress")
                if progress and isinstance(event, dict) and event != last_event:
                    notify(event)
                    last_event = event
                time.sleep(0.25)
        try:
            state = read_job(state_path)
            cached = completed_output(state)
            if cached is not None:
                if after_save is not None:
                    after_save()
                return cached
            if waited and state.get("status") == "failed":
                raise RuntimeError(str(state.get("error") or "Shared PDF enhancement failed"))
            state = {"status": "running"}
            write_job(state_path, state)

            def report(event):
                state["progress"] = event
                write_job(state_path, state)
                notify(event)

            try:
                output = serialized_enhancement(create, report, directory).resolve()
                output_hash = document_hash(output)
                state = {"status": "complete", "pipelineVersion": PIPELINE_VERSION, "output": str(output), "outputHash": output_hash}
                write_job(state_path, state)
                if after_save is not None:
                    after_save()
                # An enhanced PDF is also an alias for the completed result.
                # Never overwrite another job that is already running for it.
                if output_hash != input_hash:
                    alias_identity = identity_for(output_hash)
                    with (directory / f"{alias_identity}.lock").open("a") as alias_lock:
                        try:
                            fcntl.flock(alias_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        except BlockingIOError:
                            pass
                        else:
                            write_job(directory / f"{alias_identity}.json", state)
                return output
            except Exception as error:
                write_job(state_path, {"status": "failed", "error": str(error)})
                raise
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def read_message() -> dict[str, object]:
    header = sys.stdin.buffer.read(4)
    if len(header) != 4:
        raise ValueError("missing native-message header")
    length = struct.unpack("<I", header)[0]
    payload = sys.stdin.buffer.read(length)
    if len(payload) != length:
        raise ValueError("incomplete native-message payload")
    return json.loads(payload.decode("utf-8"))


def send_message(payload: dict[str, object]) -> None:
    encoded = json.dumps(payload).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def load_config() -> dict[str, object]:
    if not HOST_CONFIG.is_file():
        raise FileNotFoundError(
            f"native host is not configured; run native/install-host.sh ({HOST_CONFIG})"
        )
    return json.loads(HOST_CONFIG.read_text())


def enhancer_script() -> Path:
    enhancer_dir = Path(str(load_config()["enhancer_dir"])).expanduser().resolve()
    for name in ("ocr/scan.sh", "ocr-scanned-pdf.sh"):
        script = enhancer_dir / name
        if script.is_file():
            return script
    raise FileNotFoundError(f"enhancer script not found in {enhancer_dir} (expected ocr/scan.sh or ocr-scanned-pdf.sh)")


def safe_stem(source_url: str) -> str:
    parsed = urlparse(source_url)
    candidate = Path(unquote(parsed.path)).name or "document.pdf"
    stem = Path(candidate).stem if "." in candidate else candidate
    stem = re.sub(r"-enhanced-ocr(?:-\d+)?$", "", stem, flags=re.IGNORECASE)
    stem = re.sub(r"[^A-Za-z0-9._ -]+", "-", stem).strip(" .-_")
    return stem or "document"


def unique_output(directory: Path, stem: str) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    candidate = directory / f"{stem}-enhanced-ocr.pdf"
    index = 2
    while (
        candidate.exists()
        or candidate.with_suffix(".txt").exists()
        or candidate.with_suffix(".tagging.json").exists()
        or candidate.with_suffix(".review.jsonl").exists()
    ):
        candidate = directory / f"{stem}-enhanced-ocr-{index}.pdf"
        index += 1
    return candidate


def prettify_ocr_heading(value: str) -> str:
    text = re.sub(r"\s+", " ", value).strip(" .-_")
    if not text:
        return ""

    letters = [character for character in text if character.isalpha()]
    uppercase_ratio = (
        sum(character.isupper() for character in letters) / len(letters)
        if letters
        else 0
    )
    if uppercase_ratio < 0.9:
        return text

    small_words = {
        "A",
        "AN",
        "AND",
        "AS",
        "AT",
        "BY",
        "FOR",
        "FROM",
        "IN",
        "OF",
        "ON",
        "OR",
        "THE",
        "TO",
        "WITH",
    }
    raw_words = text.split()
    words: list[str] = []
    for index, word in enumerate(raw_words):
        core = re.sub(r"[^A-Za-z]", "", word)
        if not core:
            words.append(word)
        elif core in small_words and index not in {0, len(raw_words) - 1}:
            words.append(word.lower())
        elif core.isupper() and len(core) <= 4:
            words.append(word)
        else:
            words.append(word.capitalize())
    return " ".join(words)


def filename_stem(value: str) -> str | None:
    text = re.sub(r"\s+", " ", value).strip()
    text = re.sub(r'[\x00-\x1f/:*?"<>|\\]+', "-", text)
    text = re.sub(r"\s*-\s*", " - ", text)
    text = text.strip(" .-_")
    if not text:
        return None
    return text[:140].rstrip(" .-_")


def ocr_title_stem(report_path: Path) -> str | None:
    try:
        report = json.loads(report_path.read_text())
    except (OSError, json.JSONDecodeError):
        return None

    headings = report.get("headings")
    if not isinstance(headings, list):
        return None

    structural_heading = re.compile(
        r"^(?:appendix|chapter|contents|index|introduction|part|preface|"
        r"section|table(?:\s+of\s+contents)?)\b",
        re.IGNORECASE,
    )
    candidates: list[tuple[int, str]] = []
    for heading in headings:
        if not isinstance(heading, dict):
            continue
        try:
            page = int(heading.get("page", 0))
        except (TypeError, ValueError):
            continue
        text = prettify_ocr_heading(str(heading.get("text") or ""))
        if (
            page < 1
            or page > 2
            or len(text) < 4
            or len(text) > 140
            or structural_heading.match(text)
        ):
            continue
        candidates.append((page, text))

    if not candidates:
        return None

    title_page = min(page for page, _text in candidates)
    parts: list[str] = []
    for page, text in candidates:
        if page != title_page or text in parts:
            continue
        proposed = " - ".join([*parts, text])
        if len(proposed) > 140:
            if not parts:
                parts.append(text[:140].rstrip())
            break
        parts.append(text)
        if len(parts) == 3:
            break

    return filename_stem(" - ".join(parts))


def rename_for_ocr_title(output_path: Path) -> Path:
    report_path = output_path.with_suffix(".tagging.json")
    title_stem = ocr_title_stem(report_path)
    if not title_stem:
        return output_path

    preferred_output = output_path.parent / f"{title_stem}-enhanced-ocr.pdf"
    if preferred_output == output_path:
        return output_path

    titled_output = unique_output(output_path.parent, title_stem)
    moves = [
        (output_path, titled_output),
        (output_path.with_suffix(".txt"), titled_output.with_suffix(".txt")),
        (report_path, titled_output.with_suffix(".tagging.json")),
    ]
    if not all(source.exists() for source, _destination in moves):
        return output_path
    review_path = output_path.with_suffix(".review.jsonl")
    if review_path.exists():
        moves.append((review_path, titled_output.with_suffix(".review.jsonl")))

    for source, destination in moves:
        source.replace(destination)

    titled_report = titled_output.with_suffix(".tagging.json")
    try:
        report = json.loads(titled_report.read_text())
        report["output"] = str(titled_output)
        titled_report.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
    except (OSError, json.JSONDecodeError, TypeError):
        pass

    return titled_output


def input_from_url(source_url: str, temporary_directory: Path) -> tuple[Path, bool]:
    parsed = urlparse(source_url)
    if parsed.scheme == "file":
        path = Path(unquote(parsed.path)).expanduser().resolve()
        if not path.is_file():
            raise FileNotFoundError(f"local PDF not found: {path}")
        return path, True

    if parsed.scheme not in {"http", "https"}:
        raise ValueError(f"unsupported PDF source scheme: {parsed.scheme or '(none)'}")

    input_path = temporary_directory / f"{safe_stem(source_url)}.pdf"
    request = Request(
        source_url,
        headers={"User-Agent": "Mozilla/5.0 PDFMagicEnhancer/1.0"},
    )
    with urlopen(request, timeout=120) as response, input_path.open("wb") as output:
        shutil.copyfileobj(response, output)
    return input_path, False


def pikepdf_python() -> list[str]:
    candidates: list[list[str]] = []
    # Use the same Enhancer-owned environment for metadata stamping as OCR.
    # The host itself may run on an OS Python without the PDF dependencies.
    if HOST_CONFIG.is_file():
        try:
            config = json.loads(HOST_CONFIG.read_text())
            enhancer_dir = config.get("enhancer_dir")
            if isinstance(enhancer_dir, str) and enhancer_dir.strip():
                venv_python = Path(enhancer_dir).expanduser() / ".venv" / "bin" / "python"
                if venv_python.is_file():
                    candidates.append([str(venv_python)])
        except (OSError, ValueError, TypeError):
            pass
    candidates.extend([[sys.executable], ["python3"]])
    ocrmypdf = shutil.which("ocrmypdf")
    if ocrmypdf:
        first_line = Path(ocrmypdf).read_text(errors="ignore").splitlines()[0]
        if first_line.startswith("#!"):
            candidates.append(shlex.split(first_line[2:]))

    for command in candidates:
        try:
            subprocess.run(
                [*command, "-c", "import pikepdf"],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            return command
        except (OSError, subprocess.CalledProcessError):
            continue

    raise RuntimeError("could not find the Python environment that provides pikepdf")


def stamp_source_url(output_path: Path, reference_url: str) -> None:
    subprocess.run(
        [
            *pikepdf_python(),
            str(Path(__file__).resolve()),
            "--stamp",
            str(output_path),
            reference_url,
        ],
        check=True,
        stdout=sys.stderr,
    )

    qpdf = shutil.which("qpdf")
    if qpdf:
        subprocess.run([qpdf, "--warning-exit-0", "--check", str(output_path)], check=True, stdout=sys.stderr)


def progress_from_log(line: str) -> dict[str, object] | None:
    marker = re.fullmatch(r"PDF_MAGIC_PROGRESS (paddleocr|ocr|review|finalizing)(?: (\d+)(?:/(\d+))?)?", line.strip())
    if marker:
        event = {"type": "progress", "stage": marker[1]}
        if marker[1] == "ocr" and marker[3]:
            event.update(completed=int(marker[2]), total=int(marker[3]))
        elif marker[1] in {"ocr", "review"} and marker[2]:
            event.update(completed=0, total=int(marker[2]))
        return event
    reviewed = re.search(r"Reviewed page (\d+)/(\d+)", line)
    if reviewed:
        return {"type": "progress", "stage": "review", "completed": int(reviewed[1]), "total": int(reviewed[2])}
    return None


def performance_profile(value: object) -> str:
    if not isinstance(value, str) or value not in {"background", "balanced", "maximum"}:
        raise ValueError("unsupported enhancement performance profile")
    return value


def read_pause_controls(fd: int, lease: Path, stop: threading.Event) -> None:
    """Read only job-local pause/resume commands; release the lease on EOF."""
    buffer = bytearray()
    paused = False
    try:
        while not stop.is_set():
            if paused:
                lease.touch()
            if not select.select([fd], [], [], 0.25)[0]:
                continue
            chunk = os.read(fd, 65536)
            if not chunk:
                break
            buffer.extend(chunk)
            while len(buffer) >= 4:
                length = struct.unpack_from("<I", buffer)[0]
                if length > 65536:
                    return
                if len(buffer) < length + 4:
                    break
                message = json.loads(buffer[4:length + 4])
                del buffer[:length + 4]
                action = message.get("action") if isinstance(message, dict) else None
                if action == "enhance-pdf-pause":
                    paused = True
                    lease.touch()
                elif action == "enhance-pdf-resume":
                    paused = False
                    lease.unlink(missing_ok=True)
    except (OSError, ValueError):
        # The browser may disconnect midway through a native message.
        pass
    finally:
        lease.unlink(missing_ok=True)


def run_enhancer(command: list[str], progress: bool, report_progress=None, *, checkpoint: Path | None = None,
                 performance: str = "background", pause_lease: Path | None = None,
                 slot_fd: int | None = None) -> None:
    environment = {**os.environ, "PYTHONUNBUFFERED": "1",
                   "PDF_MAGIC_PERFORMANCE": performance_profile(performance)}
    if checkpoint is not None:
        environment["PDF_MAGIC_REVIEW_CHECKPOINT"] = str(checkpoint)
    if pause_lease is not None:
        environment["PDF_MAGIC_PAUSE_LEASE"] = str(pause_lease)
    # The shell keeps the enhancement slot until it exits even if the browser
    # terminates this native host while OCR is still running.
    pass_fds = () if slot_fd is None else (slot_fd,)
    if not progress and report_progress is None:
        result = subprocess.run(command, stdout=sys.stderr, stderr=subprocess.PIPE, text=True, env=environment,
                                pass_fds=pass_fds)
        if result.returncode:
            raise RuntimeError(result.stderr.strip()[-2000:] or f"PDF enhancement failed (exit {result.returncode})")
        return
    logs = deque(maxlen=80)
    stop_controls = threading.Event()
    controls = None

    def finish_controls():
        stop_controls.set()
        if controls is not None:
            controls.join()

    def notify_control(state):
        try:
            send_message({"type": "enhancement-control", "state": state})
        except BrokenPipeError:
            finish_controls()

    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          text=True, bufsize=1, env=environment, pass_fds=pass_fds) as process:
        try:
            for line in process.stdout:
                logs.append(line)
                print(line, file=sys.stderr, end="")
                if pause_lease is not None and line.startswith("PDF_MAGIC_CONTROL "):
                    state = line.strip().split()[-1]
                    if state == "ready" and controls is None:
                        controls = threading.Thread(target=read_pause_controls,
                                                    args=(sys.stdin.fileno(), pause_lease, stop_controls))
                        controls.start()
                        notify_control("ready")
                    elif controls is not None and state in {"paused", "resumed", "done"}:
                        if state == "done":
                            finish_controls()
                        notify_control(state)
                    continue
                if line.startswith("PDF_MAGIC_OLLAMA_RETRY "):
                    try:
                        ensure_ollama(lambda _: None)
                    except RuntimeError as error:
                        print(error, file=sys.stderr)
                event = progress_from_log(line)
                if event:
                    if report_progress is not None:
                        report_progress(event)
                    elif progress:
                        send_message(event)
            code = process.wait()
        finally:
            finish_controls()
            if controls is not None:
                notify_control("done")
    if code:
        details = "".join(logs).strip()
        if re.search(r"^RuntimeError: Ollama request failed .*Connection refused", details, re.MULTILINE):
            raise RuntimeError("Ollama stopped responding during text review. Retry Enhance PDF to start it again.")
        raise RuntimeError(details[-2000:] or f"PDF enhancement failed (exit {code})")


def model_name(value: object) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}", value):
        raise ValueError("Enter a valid Ollama model name")
    return value


def ollama_models() -> dict[str, object]:
    with urlopen(f"{OLLAMA_API}/tags", timeout=8) as response:
        payload = json.load(response)
    return {
        "ok": True,
        "models": sorted({item["name"] for item in payload["models"]
                          if isinstance(item.get("name"), str)}),
        "defaultExtractModel": DEFAULT_EXTRACT_MODEL,
        "defaultReviewModel": DEFAULT_REVIEW_MODEL,
        "defaultAdvancedReviewModel": DEFAULT_ADVANCED_REVIEW_MODEL,
    }


def pull_ollama_model(name: str) -> None:
    request = Request(f"{OLLAMA_API}/pull",
                      data=json.dumps({"model": model_name(name), "stream": True}).encode(),
                      headers={"Content-Type": "application/json"})
    with urlopen(request, timeout=120) as response:
        for line in response:
            event = json.loads(line)
            if event.get("error"):
                raise RuntimeError(str(event["error"]))
            send_message({"type": "model-progress", "status": str(event.get("status", "")),
                          "completed": event.get("completed"), "total": event.get("total")})
            if event.get("status") == "success":
                return
    raise RuntimeError("Ollama model download ended before completion")


def selected_models(message: dict[str, object]) -> dict[str, str]:
    options = {key: model_name(message[field])
               for field, key in (("extractModel", "extract_model"), ("reviewModel", "review_model"),
                                  ("advancedReviewModel", "advanced_review_model"))
               if field in message}
    if "performanceProfile" in message:
        options["performance"] = performance_profile(message["performanceProfile"])
    return options


def enhancement_options(mode: str, extract_model: str | None = None,
                        review_model: str | None = None,
                        advanced_review_model: str | None = None) -> list[str]:
    if mode not in {"light", "deep"}:
        raise ValueError(f"unsupported enhancement mode: {mode}")
    # Existing text may itself be faulty OCR. Re-read every page and
    # require image-based AI review before calling it enhanced.
    options = ["--force-ocr", "--ai-review"]
    if extract_model is None:
        extract_model = DEFAULT_EXTRACT_MODEL
    if advanced_review_model is not None and advanced_review_model == (review_model or DEFAULT_REVIEW_MODEL):
        raise ValueError("Choose different standard and advanced reviewers")
    for flag, name in (("--extract-model", extract_model), ("--review-model", review_model),
                       ("--advanced-review-model", advanced_review_model)):
        if name is not None:
            options.extend([flag, model_name(name)])
    return options


def enhance_pdf(
    source_url: str,
    reference_url: str,
    uploaded_path: Path | None = None,
    progress: bool = False,
    enhancement_mode: str = "deep",
    extract_model: str | None = None,
    review_model: str | None = None,
    performance: str = "background",
    pause_control: bool = False,
    advanced_review_model: str | None = None,
) -> Path:
    performance = performance_profile(performance)
    enhancer = enhancer_script()

    with tempfile.TemporaryDirectory(prefix="pdf-magic-enhancer-") as temp_name:
        temporary_directory = Path(temp_name)
        input_path = uploaded_path
        if input_path is None:
            input_path, _ = input_from_url(source_url, temporary_directory)
        # Keep web copies and copies awaiting a browser Save As in app data.
        web_output_directory = (
            Path.home() / "Library/Application Support/PDF Magic/Enhanced"
            if sys.platform == "darwin"
            else Path.home() / ".local/share/pdf-magic/enhanced"
        )
        output_directory = web_output_directory
        source = urlparse(source_url)
        if source.scheme == "file":
            source_directory = Path(unquote(source.path)).parent
            try:
                # Tagging creates and replaces files in the destination directory.
                with tempfile.NamedTemporaryFile(prefix=".pdfmagic-", dir=source_directory):
                    pass
            except (PermissionError, FileNotFoundError):
                pass
            else:
                output_directory = source_directory
        options = enhancement_options(enhancement_mode, extract_model, review_model, advanced_review_model)
        jobs = web_output_directory / ".jobs"
        input_hash = document_hash(input_path)
        cache_key = json.dumps(options[2:]) if len(options) > 2 else ""
        checkpoint_hash = hashlib.sha256(f"{input_hash}:{cache_key}".encode()).hexdigest() if cache_key else input_hash
        checkpoint = jobs / f"{checkpoint_hash}.review-v{PIPELINE_VERSION}"

        def create(report, slot_fd):
            ensure_ollama(report)
            output_path = unique_output(output_directory, safe_stem(source_url))
            run_enhancer(
                ["/bin/bash", str(enhancer), str(input_path), str(output_path), *options],
                progress, report_progress=report, checkpoint=checkpoint, performance=performance, slot_fd=slot_fd,
                **({"pause_lease": temporary_directory / "pause"} if pause_control and progress else {}),
            )
            report({"type": "progress", "stage": "finalizing"})
            output_path = rename_for_ocr_title(output_path)
            stamp_source_url(output_path, reference_url)
            return output_path

        return shared_enhancement(
            input_path, create, progress, jobs, cache_key=cache_key, input_hash=input_hash,
            after_save=lambda: shutil.rmtree(checkpoint, ignore_errors=True),
        )


def enhance_uploaded_pdf(message: dict[str, object]) -> Path:
    source_url = str(message.get("sourceUrl") or "")
    reference_url = str(message.get("referenceUrl") or "")
    byte_length = message.get("byteLength")
    enhancement_mode = str(message.get("enhancementMode") or "deep")
    if not source_url or not reference_url:
        raise ValueError("sourceUrl and referenceUrl are required")
    if type(byte_length) is not int or byte_length <= 0:
        raise ValueError("positive PDF byteLength is required")
    with tempfile.TemporaryDirectory(prefix="pdf-magic-upload-") as folder:
        path = Path(folder) / "source.pdf"
        received = 0
        with path.open("wb") as output:
            send_message({"ok": True})
            while True:
                chunk = read_message()
                if chunk.get("action") == "enhance-pdf-finish":
                    break
                if chunk.get("action") != "enhance-pdf-chunk":
                    raise ValueError("expected PDF chunk or finish")
                data = base64.b64decode(chunk.get("data", ""), validate=True)
                if not data or len(data) > 256 * 1024:
                    raise ValueError("invalid PDF chunk size")
                received += len(data)
                if received > byte_length:
                    raise ValueError("PDF upload exceeds declared byteLength")
                output.write(data)
                send_message({"ok": True})
        if received != byte_length:
            raise ValueError("incomplete PDF upload")
        with path.open("rb") as uploaded:
            if b"%PDF-" not in uploaded.read(1024):
                raise ValueError("uploaded document is not a PDF")
        return enhance_pdf(
            source_url,
            reference_url,
            uploaded_path=path,
            enhancement_mode=enhancement_mode,
            **selected_models(message),
            **({"progress": True} if message.get("progress") else {}),
            **({"pause_control": True} if message.get("pauseControl") is True else {}),
        )


# LAN sharing is deliberately separate from enhancement. It never resolves
# document paths or sends bytes to an external service.
LAN_SHARE_SECONDS = 120
LAN_MAX_BYTES = 256 * 1024 * 1024
PRIVATE_LAN = tuple(ipaddress.ip_network(value) for value in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
))


def lan_interfaces() -> list[dict[str, str]]:
    """Enumerate configured private IPv4 interfaces without network probes."""
    candidates = []
    if sys.platform == "darwin":
        output = subprocess.check_output(["/sbin/ifconfig", "-a", "-u"], text=True, timeout=5)
        name = ""
        for line in output.splitlines():
            if line and not line[0].isspace():
                name = line.split(":", 1)[0]
            match = re.search(r"\binet (\d+\.\d+\.\d+\.\d+) netmask (0x[0-9a-f]+)", line)
            if match:
                mask = str(ipaddress.IPv4Address(int(match[2], 16)))
                candidates.append((name, match[1], mask))
    elif sys.platform.startswith("linux"):
        output = subprocess.check_output(["ip", "-j", "-4", "addr", "show", "up"], text=True, timeout=5)
        for interface in json.loads(output):
            for address in interface.get("addr_info", []):
                candidates.append((interface["ifname"], address["local"], address["prefixlen"]))
    result = {}
    for name, address, mask in candidates:
        try:
            interface = ipaddress.IPv4Interface(f"{address}/{mask}")
        except ValueError:
            continue
        if any(interface.ip in network and interface.network.subnet_of(network) for network in PRIVATE_LAN):
            result[address] = {"name": name, "address": address, "network": str(interface.network)}
    return list(result.values())


class LocalPDFServer(HTTPServer):
    """One bounded HTTP connection at a time; cancellation closes its socket."""
    allow_reuse_address = False

    def __init__(self, address, network, pdf, stopped):
        self.network = ipaddress.ip_network(network)
        self.pdf = pdf
        self.stopped = stopped
        self.token = secrets.token_urlsafe(32)
        self.consumed = False
        self.completed = False
        self.connection = None
        super().__init__((address, 0), LocalPDFHandler)
        self.deadline = time.monotonic() + LAN_SHARE_SECONDS

    def server_bind(self):
        # HTTPServer.server_bind normally calls getfqdn(), which can spend
        # tens of seconds on reverse DNS for a private or loopback address.
        # The share binds to and advertises only a literal IPv4 address.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address

    def get_request(self):
        connection, peer = super().get_request()
        connection.settimeout(2)
        self.connection = connection
        if self.stopped.is_set():
            self.close_active()
        return connection, peer

    def close_request(self, request):
        super().close_request(request)
        self.connection = None

    def close_active(self):
        connection = self.connection
        if connection is not None:
            try:
                connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    def handle_error(self, request, client_address):
        # Never print the request path, token, peer, or source filename.
        pass

    @property
    def address_header(self):
        host, port = self.server_address
        return f"{host}:{port}"

    @property
    def url(self):
        return f"http://{self.address_header}/{self.token}"


class LocalPDFHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def do_GET(self):
        server = self.server
        if (server.stopped.is_set() or time.monotonic() >= server.deadline
                or server.consumed
                or ipaddress.ip_address(self.client_address[0]) not in server.network
                or self.headers.get("Host") != server.address_header
                or self.headers.get("Range") is not None
                or not secrets.compare_digest(self.path.encode("utf-8"), f"/{server.token}".encode("ascii"))):
            self.send_response(404)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        # Consume before sending any bytes. A broken connection cannot replay;
        # the viewer must explicitly create another independent transfer.
        server.consumed = True
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/pdf")
            self.send_header("Content-Disposition", 'attachment; filename="document.pdf"')
            self.send_header("Content-Length", str(os.fstat(server.pdf.fileno()).st_size))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            server.pdf.seek(0)
            while data := server.pdf.read(64 * 1024):
                if server.stopped.is_set() or time.monotonic() >= server.deadline:
                    return
                self.wfile.write(data)
            server.completed = True
        finally:
            server.stopped.set()


def share_local_pdf(message: dict[str, object]) -> None:
    address = message.get("address")
    length = message.get("byteLength")
    interfaces = {entry["address"]: entry for entry in lan_interfaces()}
    if not isinstance(address, str) or address not in interfaces:
        raise ValueError("Choose an available private IPv4 network interface.")
    if type(length) is not int or not 0 < length <= LAN_MAX_BYTES:
        raise ValueError("The PDF must be between 1 byte and 256 MiB.")
    # POSIX TemporaryFile is anonymous/unlinked, so even a browser killing
    # the native process releases its bytes without leaving a named PDF behind.
    with tempfile.TemporaryFile(prefix="pdf-magic-share-") as pdf:
        received = 0
        send_message({"ok": True})
        while True:
            chunk = read_message()
            if chunk.get("action") == "share-pdf-finish":
                break
            if chunk.get("action") != "share-pdf-chunk":
                raise ValueError("Invalid local transfer request.")
            data = base64.b64decode(chunk.get("data", ""), validate=True)
            if not data or len(data) > 256 * 1024 or received + len(data) > length:
                raise ValueError("Invalid local transfer chunk.")
            received += len(data)
            pdf.write(data)
            send_message({"ok": True})
        if received != length:
            raise ValueError("Incomplete PDF transfer.")
        pdf.flush()
        pdf.seek(0)
        if b"%PDF-" not in pdf.read(1024):
            raise ValueError("The document is not a PDF.")
        stopped = threading.Event()
        server = LocalPDFServer(address, interfaces[address]["network"], pdf, stopped)

        def cancel_on_disconnect():
            # Do not block a daemon thread on Python's buffered stdin during
            # shutdown. Any extra native frame or disconnect ends this share.
            while not stopped.is_set():
                try:
                    readable, _, _ = select.select([sys.stdin.fileno()], [], [], 0.1)
                    if not readable:
                        continue
                    os.read(sys.stdin.fileno(), 1)
                except (OSError, ValueError):
                    pass
                stopped.set()
                server.close_active()
                return

        worker = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
        watcher = threading.Thread(target=cancel_on_disconnect, daemon=True)
        try:
            worker.start()
            watcher.start()
            send_message({"ok": True, "url": server.url, "expiresIn": LAN_SHARE_SECONDS})
            stopped.wait(max(0, server.deadline - time.monotonic()))
        finally:
            stopped.set()
            server.close_active()
            server.shutdown()
            server.server_close()
            worker.join()
            watcher.join()
        send_message({"ok": True, "type": "share-pdf-ended",
                      "state": "downloaded" if server.completed else "ended"})


def stamp_mode() -> int:
    if len(sys.argv) != 4:
        print("Usage: pdfmagic-enhancer-host.py --stamp OUTPUT.pdf SOURCE_URL", file=sys.stderr)
        return 2

    import pikepdf

    path = Path(sys.argv[2]).resolve()
    source_url = sys.argv[3].strip()
    if not path.is_file():
        raise FileNotFoundError(f"PDF not found: {path}")
    if not source_url:
        raise ValueError("SOURCE_URL must not be empty")

    temporary = path.with_name(f".{path.name}.metadata.tmp")
    if temporary.exists():
        temporary.unlink()

    with pikepdf.open(path) as pdf:
        pikepdf.models.PdfMetadata.register_xml_namespace(
            "https://pdfmagic.org/ns/1.0/", "pdfmagic"
        )
        with pdf.open_metadata(set_pikepdf_as_editor=False, update_docinfo=False) as metadata:
            existing_url = str(metadata.get("pdfmagic:href") or pdf.docinfo.get("/PDFMagicSourceURL") or "")
            if urlparse(source_url).scheme == "file" and urlparse(existing_url).scheme in {"http", "https"}:
                source_url = existing_url
            metadata["pdfmagic:href"] = source_url
        if "/PDFMagicSourceURL" in pdf.docinfo:
            del pdf.docinfo["/PDFMagicSourceURL"]
        pdf.save(temporary)

    os.replace(temporary, path)
    return 0


def main() -> int:
    # Browsers launched from Finder do not inherit the shell's Homebrew PATH.
    os.environ["PATH"] = os.pathsep.join(
        ["/opt/homebrew/bin", "/usr/local/bin", os.environ.get("PATH", os.defpath)]
    )
    if len(sys.argv) > 1 and sys.argv[1] == "--stamp":
        return stamp_mode()

    try:
        message = read_message()
        if message.get("action") == "share-pdf-interfaces":
            send_message({"ok": True, "interfaces": lan_interfaces()})
            return 0
        if message.get("action") == "share-pdf-start":
            share_local_pdf(message)
            return 0
        if message.get("action") == "list-ollama-models":
            enhancer_script()
            ensure_ollama(lambda _: None)
            send_message(ollama_models())
            return 0
        if message.get("action") == "pull-ollama-model":
            load_config()
            ensure_ollama(lambda _: None)
            pull_ollama_model(message.get("model"))
            send_message({"ok": True})
            return 0
        if message.get("action") not in {"enhance-pdf", "enhance-pdf-start"}:
            raise ValueError("unsupported native-host action")

        source_url = str(message.get("sourceUrl") or "")
        reference_url = str(message.get("referenceUrl") or "")
        if not source_url or not reference_url:
            raise ValueError("sourceUrl and referenceUrl are required")

        output_path = (
            enhance_uploaded_pdf(message) if message["action"] == "enhance-pdf-start"
            else enhance_pdf(
                source_url,
                reference_url,
                enhancement_mode=str(message.get("enhancementMode") or "deep"),
                **selected_models(message),
                **({"progress": True} if message.get("progress") else {}),
                **({"pause_control": True} if message.get("pauseControl") is True else {}),
            )
        )
        send_message(
            {
                "ok": True,
                "outputUrl": output_path.as_uri(),
                "referenceUrl": reference_url,
            }
        )
        return 0
    except Exception as error:
        send_message({"ok": False, "error": str(error)})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
