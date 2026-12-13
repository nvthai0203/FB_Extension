// Lightweight checks with no dependencies: JS syntax, JSON validity, and that
// every file and message referenced by manifest.json / popup.html exists.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const errors = [];
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));

for (const file of ["shared/defaults.js", "content/content.js", "popup/popup.js"]) {
  try {
    execFileSync(process.execPath, ["--check", path.join(ROOT, file)], { stdio: "pipe" });
  } catch (err) {
    errors.push(`${file}: ${err.stderr}`);
  }
}

const manifest = readJson("manifest.json");
const referenced = [
  manifest.action.default_popup,
  ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon),
  ...manifest.content_scripts.flatMap((cs) => [...cs.js, ...cs.css]),
];
for (const file of referenced) {
  if (!exists(file)) errors.push(`manifest.json references missing file ${file}`);
}

const locales = fs.readdirSync(path.join(ROOT, "_locales"));
const messages = Object.fromEntries(
  locales.map((loc) => [loc, readJson(`_locales/${loc}/messages.json`)])
);
const needed = new Set();
JSON.stringify(manifest).replace(/__MSG_(\w+)__/g, (_, key) => needed.add(key));
const popupHtml = fs.readFileSync(path.join(ROOT, "popup/popup.html"), "utf8");
popupHtml.replace(/data-i18n="(\w+)"/g, (_, key) => needed.add(key));
for (const src of ["popup/popup.js", "content/content.js"]) {
  const code = fs.readFileSync(path.join(ROOT, src), "utf8");
  code.replace(/(?:getMessage|setStatus|\bt)\("(\w+)"/g, (_, key) => needed.add(key));
}
for (const [loc, msgs] of Object.entries(messages)) {
  for (const key of needed) {
    if (!msgs[key]) errors.push(`_locales/${loc}: missing message "${key}"`);
  }
}

const defaultsKeys = Object.keys(
  new Function(`const globalThis = {}; ${fs.readFileSync(path.join(ROOT, "shared/defaults.js"), "utf8")}; return globalThis.FBC_DEFAULT_SETTINGS;`)()
);
const popupKeys = [...popupHtml.matchAll(/data-key="(\w+)"/g)].map((m) => m[1]);
if (defaultsKeys.sort().join() !== [...popupKeys].sort().join()) {
  errors.push(`popup toggles (${popupKeys}) do not match defaults (${defaultsKeys})`);
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("All checks passed.");
