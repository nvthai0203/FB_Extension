const DEFAULT_SETTINGS = globalThis.FBC_DEFAULT_SETTINGS;

const statusEl = document.getElementById("status");
const resetButton = document.getElementById("btn-defaults");
const inputs = [...document.querySelectorAll("input[data-key]")];

/** Translated message, or the text already in the HTML when none exists. */
function t(key, fallback = "") {
  return chrome.i18n.getMessage(key) || fallback;
}

function localize() {
  document.documentElement.lang = t("langCode", document.documentElement.lang);
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n, el.textContent);
  });
}

function setStatus(key, { error = false } = {}) {
  statusEl.textContent = t(key, statusEl.textContent);
  statusEl.classList.toggle("error", error);
}

function paint(settings) {
  inputs.forEach((input) => {
    input.checked = Boolean(settings[input.dataset.key]);
  });
}

function setDisabled(disabled) {
  inputs.forEach((input) => {
    input.disabled = disabled;
  });
  resetButton.disabled = disabled;
}

async function onToggle(input) {
  const key = input.dataset.key;
  const value = input.checked;
  try {
    // Write only the changed key: read-modify-write of the whole object
    // loses updates when two toggles are flipped in quick succession.
    await chrome.storage.sync.set({ [key]: value });
    setStatus("statusUpdated");
  } catch (err) {
    console.error("FB Clean: failed to save setting", key, err);
    input.checked = !value;
    setStatus("statusError", { error: true });
  }
}

async function onReset() {
  try {
    await chrome.storage.sync.set({ ...DEFAULT_SETTINGS });
    paint(DEFAULT_SETTINGS);
    setStatus("statusReset");
  } catch (err) {
    console.error("FB Clean: failed to reset settings", err);
    setStatus("statusError", { error: true });
  }
}

async function init() {
  localize();
  setDisabled(true);
  try {
    paint(await chrome.storage.sync.get(DEFAULT_SETTINGS));
  } catch (err) {
    console.error("FB Clean: failed to load settings", err);
    setStatus("statusError", { error: true });
    return;
  }
  setDisabled(false);
  setStatus("statusReady");

  inputs.forEach((input) => {
    input.addEventListener("change", () => onToggle(input));
  });
  resetButton.addEventListener("click", onReset);
}

init();
