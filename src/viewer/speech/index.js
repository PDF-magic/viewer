import { pdfDocumentSessionReady } from "../document/session.js";
import { pdfSpeechPassages, restoredSpeechPosition } from "./passages.js";

const get = id => document.getElementById("pdf-speech-" + id);
const toggle = get("play"), audio = get("audio"), status = get("status"), passage = get("passage"), rate = get("rate");
const speak = text => chrome.runtime.sendNativeMessage("org.pdfmagic.enhancer", { action: "speak-pdf-passage", text });
let documentSession, location, objectUrl, generation = 0, visiblePage = 1, writtenSecond = -1;
let loadedPassages = [], loadedPage = 0, loading = false, currentPageElement;
const key = () => documentSession?.fingerprint && "pdfmagic-read-aloud:" + documentSession.fingerprint;

window.addEventListener("pdf-viewer-page-changed", event => { visiblePage = event.detail.pageNumber; });

function savePosition() {
  const id = key();
  if (id && location) void chrome.storage.local.set({ [id]: {
    page: location.page, index: location.index, second: Number(audio.currentTime) || 0,
  } }).catch(() => {});
}

function resetAudio() {
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  audio.hidden = true;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = null;
  currentPageElement?.classList.remove("pdf-speech-reading-page");
  currentPageElement = null;
}

async function getPassages(page) {
  if (page === loadedPage) return loadedPassages;
  const data = await documentSession.document.getPage(page);
  const content = await data.getTextContent();
  loadedPassages = pdfSpeechPassages(content.items);
  loadedPage = page;
  return loadedPassages;
}

async function findPassage(page, index, direction, request) {
  while (page >= 1 && page <= documentSession.document.numPages) {
    const items = await getPassages(page);
    if (request !== generation) return null;
    const candidate = index === -1 ? items.length - 1 : index;
    if (items[candidate]) return { page, index: candidate, text: items[candidate] };
    page += direction;
    index = direction < 0 ? -1 : 0;
  }
  return null;
}

async function loadAndPlay(page, index, direction = 1, second = 0) {
  const request = ++generation;
  loading = true;
  resetAudio();
  toggle.textContent = "Cancel";
  status.textContent = "Preparing local speech…";
  passage.hidden = true;
  try {
    const next = await findPassage(page, index, direction, request);
    if (request !== generation) return;
    if (!next) {
      status.textContent = "No more readable text in this direction.";
      return;
    }
    const reply = await speak(next.text);
    if (request !== generation) return;
    if (!reply?.ok || typeof reply.audio !== "string") {
      throw new Error(reply?.error || "The native host did not return speech audio.");
    }
    const bytes = Uint8Array.from(atob(reply.audio), ch => ch.charCodeAt(0));
    objectUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
    audio.src = objectUrl;
    audio.hidden = false;
    audio.playbackRate = Number(rate.value);
    if (second > 0) audio.addEventListener("loadedmetadata", () => {
      if (request === generation && second < audio.duration) audio.currentTime = second;
    }, { once: true });
    location = next;
    writtenSecond = -1;
    passage.textContent = next.text;
    passage.hidden = false;
    currentPageElement = document.querySelector(`.page[data-page="${next.page}"]`);
    currentPageElement?.classList.add("pdf-speech-reading-page");
    window.dispatchEvent(new CustomEvent("pdf-viewer-speech-page", { detail: { pageNumber: next.page } }));
    status.textContent = `Page ${next.page}, passage ${next.index + 1}`;
    await audio.play();
    if (request === generation) savePosition();
  } catch (error) {
    if (request !== generation) return;
    resetAudio();
    status.textContent = "Local playback unavailable. Check the eSpeak NG and native host setup.";
    status.title = error.message;
  } finally {
    if (request === generation) {
      loading = false;
      toggle.textContent = audio.paused ? "Play" : "Pause";
    }
  }
}

async function start() {
  if (loading) {
    generation += 1;
    loading = false;
    toggle.textContent = "Play";
    status.textContent = "Playback canceled.";
    return;
  }
  if (!audio.paused) { audio.pause(); return; }
  if (objectUrl && !audio.ended) {
    try { await audio.play(); }
    catch { status.textContent = "Playback blocked. Press Play again or use the audio controls."; }
    return;
  }
  if (!documentSession) {
    const request = ++generation;
    loading = true;
    toggle.textContent = "Cancel";
    const ready = await pdfDocumentSessionReady;
    if (request !== generation) return;
    documentSession = ready;
    if (!documentSession) {
      loading = false;
      toggle.textContent = "Play";
      status.textContent = "No PDF text available.";
      return;
    }
    const id = key();
    if (id) {
      try {
        const saved = (await chrome.storage.local.get(id))[id];
        if (request !== generation) return;
        location = restoredSpeechPosition(saved, documentSession.document.numPages);
      } catch { /* Local playback still works with persistence unavailable. */ }
    }
  }
  await loadAndPlay(location?.page ?? visiblePage, location?.index ?? 0, 1, location?.second ?? 0);
}

toggle.addEventListener("click", () => void start());
get("stop").addEventListener("click", () => {
  generation += 1;
  loading = false;
  savePosition();
  resetAudio();
  location = null;
  passage.hidden = true;
  status.textContent = "Playback stopped.";
  toggle.textContent = "Play";
});
get("next").addEventListener("click", () => {
  if (documentSession && location) void loadAndPlay(location.page, location.index + 1);
});
get("prev").addEventListener("click", () => {
  if (!documentSession || !location) return;
  if (location.index > 0) void loadAndPlay(location.page, location.index - 1, -1);
  else void loadAndPlay(location.page - 1, -1, -1);
});
rate.addEventListener("change", () => { audio.playbackRate = Number(rate.value); });
audio.addEventListener("play", () => { toggle.textContent = "Pause"; });
audio.addEventListener("pause", () => {
  if (!loading) {
    toggle.textContent = "Play";
    if (objectUrl && !audio.hidden) savePosition();
  }
});
audio.addEventListener("timeupdate", () => {
  if (audio.hidden || Math.floor(audio.currentTime / 3) === writtenSecond) return;
  writtenSecond = Math.floor(audio.currentTime / 3);
  savePosition();
});
audio.addEventListener("ended", () => {
  if (location) void loadAndPlay(location.page, location.index + 1);
});
window.addEventListener("pagehide", () => { if (!audio.hidden) savePosition(); });
