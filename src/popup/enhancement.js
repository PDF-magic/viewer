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
