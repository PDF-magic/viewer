import { access, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";

function fail(message) {
  throw new Error(message);
}

async function requireFile(path, label = path) {
  try {
    await access(path);
  } catch {
    fail(`${label} does not exist: ${path}`);
  }
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function validateManifest(path, expected) {
  const manifest = await readJson(path);
  const root = dirname(path);

  if (manifest.manifest_version !== 3) {
    fail(`${path}: expected Manifest V3`);
  }

  const worker = manifest.background?.service_worker;
  if (worker !== expected.worker) {
    fail(`${path}: expected background worker ${expected.worker}, got ${worker}`);
  }
  await requireFile(join(root, worker), `${path} background worker`);

  const pdfHandler = manifest.mime_types_handler?.["application/pdf"];
  if (!pdfHandler) {
    fail(`${path}: missing application/pdf MIME handler`);
  }
  if (pdfHandler.handler_url !== expected.handler) {
    fail(`${path}: expected PDF handler ${expected.handler}, got ${pdfHandler.handler_url}`);
  }
  if (pdfHandler.can_embed !== true) {
    fail(`${path}: application/pdf handler must set can_embed to true`);
  }
  await requireFile(join(root, pdfHandler.handler_url), `${path} PDF handler`);

  const viewerHtml = await readFile(join(root, pdfHandler.handler_url), "utf8");
  for (const [, asset] of viewerHtml.matchAll(/(?:src|href)="([^"]+)"/g)) {
    if (/^https?:\/\//i.test(asset)) continue;
    await requireFile(join(root, dirname(pdfHandler.handler_url), asset), `${path} viewer asset`);
  }
  const optionsPage = manifest.options_ui?.page;
  if (optionsPage !== expected.options || !manifest.options_ui?.open_in_tab) {
    fail(`${path}: expected Viewer Home options page ${expected.options}`);
  }
  const optionsHtml = await readFile(join(root, optionsPage), "utf8");
  for (const [, asset] of optionsHtml.matchAll(/(?:src|href)="([^"]+)"/g)) {
    await requireFile(join(root, dirname(optionsPage), asset), `${path} options asset`);
  }
  for (const contentScript of manifest.content_scripts || []) {
    for (const asset of [...(contentScript.js || []), ...(contentScript.css || [])]) {
      await requireFile(join(root, asset), `${path} content script asset`);
    }
  }

  // Manifest resources must survive rebasing from src/ to dist/.
  for (const icon of Object.values(manifest.icons || {})) {
    await requireFile(join(root, icon), "extension icon");
  }
  const popup = manifest.action?.default_popup;
  if (!popup) fail(path + ": missing enhancement jobs popup");
  const popupHtml = await readFile(join(root, popup), "utf8");
  for (const [, asset] of popupHtml.matchAll(/(?:src|href)="([^"]+)"/g)) {
    await requireFile(join(root, dirname(popup), asset), `${path} popup asset`);
  }
  if (manifest.action?.default_icon) {
    await requireFile(join(root, manifest.action.default_icon), "toolbar icon");
  }
  for (const group of manifest.web_accessible_resources || []) {
    for (const resource of group.resources || []) {
      if (resource.includes("*")) fail(path + ": unexpected web-accessible resource wildcard: " + resource);
      await requireFile(join(root, resource), "web-accessible resource");
    }
  }
  for (const script of manifest.content_scripts || []) {
    // Only the conservative HTML darkening integration may run on HTTP.
    const plainHtmlScripts = [
      "content/plain-html-detection.js",
      "content/sec-comment.js",
    ];
    const scripts = (script.js || []).map((asset) => asset.replace(/^src\//, ""));
    const isPlainHtmlIntegration =
      JSON.stringify(scripts) === JSON.stringify(plainHtmlScripts) &&
      JSON.stringify(script.matches) === JSON.stringify(["http://*/*", "https://*/*"]) &&
      !script.css?.length;
    if (!isPlainHtmlIntegration &&
        !script.matches?.every((pattern) => pattern.startsWith("https://"))) {
      fail(path + ": only basic HTML darkening may use HTTP content-script matches");
    }
  }

  return manifest;
}

await validateManifest("manifest.json", {
  worker: "src/background.js",
  handler: "src/viewer.html",
  options: "src/home.html",
});

await validateManifest("dist/manifest.json", {
  worker: "background.js",
  handler: "viewer.html",
  options: "home.html",
});

for (const path of [
  "dist/viewer/viewer.js",
  "dist/viewer/viewer.css",
  "dist/viewer/sharing/summarize-with-chatgpt.js",
  "dist/content/chatgpt-summary.js",
  "dist/viewer/sharing/qr/index.js",
  "dist/viewer/sharing/qr/index.css",
  "dist/pdf.worker.min.mjs",
  "dist/cmaps",
  "dist/standard_fonts",
  "dist/wasm",
]) {
  await requireFile(path);
}

const sourceViewer = await readFile("src/viewer/viewer.js", "utf8");
const sourcePdfSource = await readFile("src/viewer/document/source.js", "utf8");
const sourceBackground = await readFile("src/background.js", "utf8");
const builtViewerModules = await Promise.all(
  ["dist/viewer/viewer.js", "dist/viewer/navigation/minimap/index.js", ...(
    await readdir("dist/viewer/chunks")
  ).filter((name) => name.endsWith(".js")).map((name) => join("dist/viewer/chunks", name))]
    .map((path) => readFile(path, "utf8")),
);

if (!sourceViewer.includes('resolvePdfSource()') || !sourcePdfSource.includes("chrome.mimeHandler.getStreamInfo")) {
  fail("The source viewer must consume the intercepted PDF stream through the shared PDF source");
}
if (!builtViewerModules.some((module) => module.includes("mimeHandler.getStreamInfo"))) {
  fail("dist/viewer/viewer.js lost the MIME-handler stream code during bundling");
}
if (!sourceBackground.includes("chrome.mimeHandler")) {
  fail("src/background.js must feature-detect chrome.mimeHandler before using the redirect fallback");
}

console.log("Extension package checks passed.");
