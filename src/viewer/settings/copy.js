// Read preferences at copy time so open documents follow changes from the popup.
export const markdownCopy = {
  get checked() { return localStorage.getItem("pdf-viewer-copy-as-markdown") === "true"; },
};

export const taggedParagraphCopy = {
  get checked() { return localStorage.getItem("pdf-viewer-copy-tagged-paragraphs") !== "false"; },
};

export const autoCopy = {
  get checked() { return localStorage.getItem("pdf-viewer-copy-on-select") === "true"; },
};
