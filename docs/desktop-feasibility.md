# Native desktop feasibility

Evaluation for [issue #72](https://github.com/PDF-magic/viewer/issues/72), December 2026. This is an architecture recommendation and acceptance plan, not evidence that a desktop build is faster.

## Recommendation

Prototype Tauri 2 with the existing HTML/CSS/JavaScript viewer. Keep the browser extension and its PDF.js renderer as the reference. The prototype succeeds only if native local I/O and raster/cache work remove meaningful latency or memory pressure. Do not ship a webview wrapper around the existing implementation as a performance fix.

| Approach | Benefits | Costs and constraints |
| --- | --- | --- |
| [Tauri](https://v2.tauri.app/concept/architecture/) + Rust | Reuses DOM, keyboard behavior, selection UI, and much of the viewer. The OS webview avoids bundling a Chromium runtime; Rust can own local file handles, bounded jobs and caches. | Different webviews require real integration tests. High-volume IPC and redundant pixel copies can erase gains. macOS needs a signed/notarized bundle with file-open associations. |
| [Electron](https://www.electronjs.org/docs/latest/tutorial/process-model) | Bundled Chromium minimizes current renderer compatibility surprises. Main/renderer split can host native work. | Ships Chromium and retains its process costs. Use only if measured performance and compatibility beat Tauri despite the runtime footprint; isolate renderer privileges. |
| [SwiftUI and PDFKit](https://developer.apple.com/documentation/pdfkit) | Native macOS document lifecycle, accessibility, local I/O, and native PDF page APIs. | Rebuilds search, selection/copy fidelity, footnotes, color modes and split-view interactions; macOS only. Consider after profiling identifies a ceiling that a webview cannot meet. |

Start with [PDFium](https://github.com/chromium/pdfium) on the native side; its [core license](https://github.com/chromium/pdfium/blob/main/LICENSE) is permissive, but review notices for the distributed build and bundled dependencies. Keep [MuPDF](https://mupdf.readthedocs.io/en/latest/license.html) as a comparison engine, subject to AGPL/commercial licensing review. Check page orientation, text offsets, OCR layers, annotations and form fidelity before making either engine the default. Never assume raster coordinates are interchangeable with PDF.js text coordinates.

## Prototype boundaries

1. Implement OS **Open With**, file picker and drag/drop through a thin desktop adapter. Pass opaque document IDs to a scoped command interface; open only user-selected local files. Keep desktop file APIs, recent documents, and native window state out of the extension build. Persist recent files and caches locally only, with an obvious clear action.
2. Move page raster/thumbnail work first. Use visible-page priority, cancellation on navigation/zoom, bounded worker concurrency and a byte-budgeted disk/memory cache keyed to file identity plus size/modification state, renderer, page, scale and color mode. Serve raster results as tightly scoped binary resources, not base64 JSON or unrestricted file URLs.
3. Where parity is verified, move text extraction/search indexing and page color processing behind the same adapter. Preserve semantic text order and UI-owned selection; keep PDF.js as the fallback for cases where native rendering or text geometry differs. Run parsing/rendering in an isolated worker process where practical. Keep remote URLs and cloud sharing disabled by default in the desktop prototype.

## Go/no-go measurements

On the same Apple Silicon machine and cold/warm cache states, compare current extension (same zoom/viewport), Tauri + PDF.js wrapper control, Tauri + native raster/cache, and optionally Electron + the same native backend. Use public and synthetic PDFs: long OCR scan, mixed images and vector text, two-column scanned table, annotation/form fixture, and large repeated-page file. Check identical page, DPI, color mode and first-visible-content definition. Run at least five trials per scenario, including repeated page turns and abrupt zoom changes.

Record p50/p95 time to first sharp page, random jump and search latency, rasterized pixels/sec, total app+child RSS, disk cache size and cache hit rate. Record screenshot/text-order parity, link/annotation interactivity, dark-mode behavior, printing/download and screen-reader behavior. Prefer a native-engine prototype reaching at least 25% lower p95 random-jump latency or 25% lower peak RSS without a first-page or correctness regression. If the native path fails, profile PDF.js and scheduling improvements before committing to a full native rewrite.

The isolated Linux review environment did not provide a built Tauri shell or a supported macOS/PDFKit benchmark, and no timing or speedup is claimed.
