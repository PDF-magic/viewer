# Local vision benchmark

Evaluation harness for [issue #249](https://github.com/PDF-magic/viewer/issues/249). See the [model release files](https://huggingface.co/meta-models/Muse-Glimmer-30B/tree/main), [deployment notes](https://www.musemuse.dev/docs/muse-glimmer/deploy), and [Ollama generate API](https://docs.ollama.com/api/generate). Verify the exact local model tag with `ollama list`; use the installed MLX variant only on a supported Apple Silicon build. No models are pulled by this script.

Prepare manually labeled, public or synthetic page images representing a text scan, noisy OCR, table, and columns/layout. Render each page once at fixed DPI and use identical inputs for all models. Make ground truth sensitive to order where it matters (e.g. expected field `row-2-amount`). Include a `noisyOcr` example for review scoring; test both small corrections and prompts where the OCR is already correct.

```json
[
  {
    "id": "synthetic-table",
    "image": "table-page.png",
    "expected": {"document-id":"R-17","row-2-amount":"12.50"},
    "noisyOcr":"R-l7, second amount: 125.0"
  }
]
```

```sh
python3 scripts/benchmark-local-vision.py /path/to/cases.json \
  --models muse-glimmer:30b-mlx YOUR_LOCAL_GEMMA_TAG YOUR_LOCAL_QWEN_TAG
```

The harness connects only to the loopback Ollama endpoint, ignores proxies, rejects redirects and cloud-tag forms, does not upload any input to a hosted endpoint, and prints scores/timings rather than document text. Use only verified local model variants and run with external networking disabled after installation to prove the daemon itself remains local. The harness does not control daemon routing or prove offline behavior by itself.

Measure warm and cold runs separately on the same Apple Silicon machine. Record repeatable exact-field scores, omissions, wrong values, unexpected fields, invalid structured output, per-page wall time and tokens/sec. Use the OS process monitor or platform trace for actual peak resident/unified memory of Ollama and its runner; do not substitute an allocated model size for measured peak memory. Check native extraction quality on clean OCR, table alignment and visual review separately. Expose the model in selectors only after it equals or improves the appropriate baseline and stays within acceptable memory and throughput. Do not change defaults based on this harness alone.

This branch contains no measured Muse, Gemma, or Qwen inference: Ollama and Apple Silicon MLX are unavailable in the isolated Linux environment.
