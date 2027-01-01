const tabs = [...document.querySelectorAll('[role="tab"]')];
const settings = document.querySelector("#settings");
const title = document.querySelector("#jobs-title");
const settingsTitle = document.querySelector("#settings-title");

function selectTab(selected) {
  for (const tab of tabs) {
    const current = tab === selected;
    tab.setAttribute("aria-selected", String(current));
    tab.tabIndex = current ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = !current;
  }
  settings.hidden = selected.id === "jobs-tab";
  title.hidden = !settings.hidden;
  settingsTitle.parentElement.hidden = settings.hidden;
  selected.focus();
}

tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", event => {
    const targets = {
      ArrowLeft: tabs.at(index - 1),
      ArrowRight: tabs[(index + 1) % tabs.length],
      Home: tabs[0],
      End: tabs.at(-1),
    };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    selectTab(targets[event.key]);
  });
});
