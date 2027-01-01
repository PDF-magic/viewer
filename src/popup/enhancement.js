import { recentJobs } from "../viewer/enhancement/jobs.js";

const status = document.querySelector("#status");
const active = document.querySelector("#active");
const recent = document.querySelector("#recent");
const open = document.querySelector("#open");

function render(list, jobs, missing) {
  const nodes = jobs.map(job => {
    const item = document.createElement("li");
    const name = document.createElement("strong");
    const details = document.createElement("span");
    name.textContent = job.name;
    details.textContent = job.active && Number.isSafeInteger(job.total) &&
      Number.isSafeInteger(job.completed) ? `${job.label} · ${job.completed} of ${job.total} pages` : job.label;
    item.append(name, details);
    if (job.error && !job.active) {
      const error = document.createElement("span");
      error.textContent = job.error;
      item.append(error);
    }
    function action(label, execute) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          if (await execute() === false) throw new Error("The job is no longer available.");
        } catch {
          details.textContent = "Could not complete this action. Try again.";
        } finally { button.disabled = false; }
      });
      item.append(button);
      return button;
    }
    if (job.active && job.controllable) {
      action(job.paused ? "Resume" : "Pause", () => chrome.runtime.sendMessage({
        type: "pdf-magic:enhancement-control", id: job.id, action: job.paused ? "resume" : "pause",
      }));
    }
    if (!job.active && ["complete", "save-needed"].includes(job.stage) && job.outputUrl) {
      let url;
      try { url = new URL(job.outputUrl); } catch { /* Invalid saved record. */ }
      if (url?.protocol === "file:" && !url.search && !url.hash) {
        item.className = "completed-job";
        const openButton = action("Open enhanced PDF", async () => {
          const prefix = chrome.runtime.getManifest().background.service_worker.startsWith("src/") ? "src/" : "";
          const destination = new URL(chrome.runtime.getURL(prefix + "viewer.html"));
          destination.searchParams.set("url", url.href);
          await chrome.tabs.create({ url: destination.href });
        });
        item.addEventListener("click", event => {
          if (!event.target.closest("button")) openButton.click();
        });
        action("Save a copy…", () => chrome.downloads.download({
          url: url.href, filename: decodeURIComponent(url.pathname.split("/").pop()), saveAs: true,
        }));
      }
    }
    return item;
  });
  if (!nodes.length) {
    const item = document.createElement("li");
    item.textContent = missing;
    nodes.push(item);
  }
  list.replaceChildren(...nodes);
}

async function refresh() {
  try {
    const jobs = recentJobs(await chrome.storage.session.get(null));
    render(active, jobs.filter(job => job.active), "No active jobs");
    render(recent, jobs.filter(job => !job.active), "No recent jobs");
    status.hidden = true;
  } catch {
    status.hidden = false;
    status.textContent = "Enhancement status is unavailable.";
  }
}

void refresh();
chrome.storage.onChanged.addListener((_changes, area) => { if (area === "session") void refresh(); });
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
if (tab?.id != null && await chrome.runtime.sendMessage({ type: "pdf-magic:can-open-current", tabId: tab.id }).catch(() => false)) {
  open.hidden = false;
  open.addEventListener("click", async () => {
    if (await chrome.runtime.sendMessage({ type: "pdf-magic:open-current", tabId: tab.id }).catch(() => false)) window.close();
  });
}
