// End-to-end tests for content/content.js + content.css against a mock
// Facebook DOM. Pages are served by Playwright's router, so no network is used.
const { test, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const DEFAULTS_JS = read("shared/defaults.js");
const CONTENT_JS = read("content/content.js");
const CONTENT_CSS = read("content/content.css");

const FEED_HTML = `
  <div role="region" aria-label="Bảng tin" id="region-feed-vi"><span>x</span></div>
  <div role="region" aria-label="Settings" id="region-settings"><span>x</span></div>
  <div role="region" aria-label="Thông tin" id="region-info"><span>x</span></div>
  <div aria-label="Stories" id="stories"><span>story</span></div>
  <div role="feed" id="feed">
    <div data-pagelet="FeedUnit_0" id="unit-ad">
      <div role="article"><span>Sponsored</span><p>Buy now</p></div>
    </div>
    <div data-pagelet="FeedUnit_1" id="unit-normal">
      <div role="article"><p>Hello friends</p>
        <div role="article" id="comment"><span>Sponsored</span></div>
        <div role="article"><a href="/reel/999">reel in a comment</a></div>
      </div>
    </div>
    <div data-pagelet="FeedUnit_2" id="unit-obfuscated">
      <div role="article"><span>Spon<span style="display:none">x7q</span>sored</span></div>
    </div>
    <div data-pagelet="FeedUnit_3" id="unit-reel">
      <div role="article"><a href="/reel/123">Watch this reel</a></div>
    </div>
    <div data-pagelet="FeedUnit_4" id="unit-suggestion">
      <div role="article"><h3>People you may know</h3><span>Alice</span></div>
    </div>
    <div data-pagelet="FeedUnit_5" id="unit-long-text">
      <div role="article"><span>I wrote a long post that mentions people you may know, and it should stay visible.</span></div>
    </div>
    <div data-pagelet="FeedUnit_6" id="unit-reels-block">
      <div><h3>Reels and short videos</h3>
        <a href="/reel/1">one</a><a href="/reel/2">two</a><a href="/reel/3">three</a>
      </div>
    </div>
    <div id="item-reels-carousel">
      <div><a href="/reel/4">four</a><a href="/reel/5">five</a></div>
    </div>
    <div id="item-post-about-reels">
      <div role="article"><span>Reels and short videos</span><p>My post about reels</p></div>
    </div>
  </div>
  <div role="region" id="region-reels-vi"><h2>Reels và video ngắn</h2><span>x</span></div>`;

function pageHtml(body) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CONTENT_CSS}</style></head>
    <body>${body}</body></html>`;
}

/**
 * Minimal chrome.* stub; window.__fbcSet(changes) simulates a popup write.
 * storage: "auto" answers right away, "hold" waits for window.__fbcResolveStorage(),
 * "never" never answers.
 */
function chromeStub({ settings: initial, storage: mode }) {
  const store = { ...initial };
  const listeners = [];
  window.chrome = {
    i18n: { getMessage: () => "" },
    storage: {
      sync: {
        get(defaults, cb) {
          const answer = () => cb({ ...defaults, ...store });
          if (mode === "hold") window.__fbcResolveStorage = answer;
          else if (mode !== "never") setTimeout(answer, 0);
        },
      },
      onChanged: { addListener: (fn) => listeners.push(fn) },
    },
  };
  window.__fbcSet = (values) => {
    const changes = {};
    for (const [key, newValue] of Object.entries(values)) {
      changes[key] = { oldValue: store[key], newValue };
      store[key] = newValue;
    }
    listeners.forEach((fn) => fn(changes, "sync"));
  };
}

let browser;
let page;

before(async () => {
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
});

async function open(url, { settings = {}, body = FEED_HTML, storage = "auto" } = {}) {
  page = await browser.newPage();
  await page.route("https://www.facebook.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: pageHtml(body) })
  );
  await page.addInitScript(chromeStub, { settings, storage });
  await page.addInitScript({ content: `${DEFAULTS_JS}\n${CONTENT_JS}` });
  await page.goto(url);
  await settle();
}

/** Wait until the content script has had a chance to process pending work. */
async function settle() {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 10)
      )
  );
}

async function visible(selector) {
  return page.locator(selector).first().isVisible();
}

async function assertVisible(selectors, expected) {
  for (const selector of selectors) {
    assert.equal(await visible(selector), expected, `${selector} visible should be ${expected}`);
  }
}

beforeEach(() => {
  page = undefined;
});
afterEach(async () => {
  await page?.close();
});

test("default settings hide stories and ads without collateral damage", async () => {
  await open("https://www.facebook.com/");
  await assertVisible(["#stories", "#unit-ad", "#unit-obfuscated"], false);
  await assertVisible(
    [
      "#region-feed-vi",
      "#region-settings",
      "#region-info",
      "#unit-normal",
      "#comment",
      "#unit-reel",
      "#unit-reels-block",
      "#item-reels-carousel",
      "#region-reels-vi",
    ],
    true
  );
});

test("a comment containing 'Sponsored' does not hide its post", async () => {
  await open("https://www.facebook.com/");
  await assertVisible(["#unit-normal"], true);
});

test("ads added later are hidden, including labels streamed into an existing post", async () => {
  await open("https://www.facebook.com/");
  await page.evaluate(() => {
    const feed = document.getElementById("feed");
    feed.insertAdjacentHTML(
      "beforeend",
      `<div data-pagelet="FeedUnit_9" id="unit-new-ad"><div role="article"><span>Được tài trợ</span></div></div>
       <div data-pagelet="FeedUnit_10" id="unit-late"><div role="article" id="late"><p>loading…</p></div></div>`
    );
  });
  await settle();
  await assertVisible(["#unit-new-ad"], false);
  await assertVisible(["#unit-late"], true);

  await page.evaluate(() => {
    document.getElementById("late").insertAdjacentHTML("afterbegin", "<span>Sponsored</span>");
  });
  await settle();
  await assertVisible(["#unit-late"], false);
});

test("settings changes apply live and can be reverted", async () => {
  await open("https://www.facebook.com/");
  await page.evaluate(() => window.__fbcSet({ hideReels: true, hideGroupsSuggestions: true }));
  await settle();
  await assertVisible(["#unit-reel", "#unit-suggestion"], false);
  // Reel link / suggestion text inside a comment or a long post must not count.
  await assertVisible(["#unit-normal", "#unit-long-text"], true);

  await page.evaluate(() => window.__fbcSet({ hideAds: false, hideStories: false }));
  await settle();
  await assertVisible(["#unit-ad", "#unit-obfuscated", "#stories"], true);
  await assertVisible(["#unit-reel"], false);
});

test("hide reels also hides the 'Reels and short videos' block", async () => {
  await open("https://www.facebook.com/", { settings: { hideReels: true } });
  await assertVisible(
    ["#unit-reel", "#unit-reels-block", "#item-reels-carousel", "#region-reels-vi"],
    false
  );
  // A post whose own text says "Reels and short videos" is a post, not the block.
  await assertVisible(["#item-post-about-reels", "#unit-normal"], true);
  await assertVisible(["#feed"], true);

  // A block streamed in later: container first, heading and links afterwards.
  await page.evaluate(() => {
    document.getElementById("feed").insertAdjacentHTML("beforeend", '<div id="item-late"><div id="late-inner"><p>loading…</p></div></div>');
  });
  await settle();
  await assertVisible(["#item-late"], true);
  await page.evaluate(() => {
    document.getElementById("late-inner").insertAdjacentHTML("beforeend", "<span>Reels</span>");
  });
  await settle();
  await assertVisible(["#item-late"], false);

  await page.evaluate(() => window.__fbcSet({ hideReels: false }));
  await settle();
  await assertVisible(["#unit-reels-block", "#item-reels-carousel", "#region-reels-vi", "#item-late"], true);
});

test("hide home feed only applies on the home page", async () => {
  await open("https://www.facebook.com/", { settings: { hideHomeFeed: true } });
  await assertVisible(["#feed"], false);
  await assertVisible(["#fbc-feed-placeholder"], true);

  // SPA navigation to a profile: Facebook swaps DOM when the route changes.
  await page.evaluate(() => {
    history.pushState({}, "", "/some.profile");
    document.body.appendChild(document.createElement("div"));
  });
  await settle();
  await assertVisible(["#feed"], true);
  assert.equal(await page.locator("#fbc-feed-placeholder").count(), 0);
  await page.close();

  await open("https://www.facebook.com/groups/123", { settings: { hideHomeFeed: true } });
  await assertVisible(["#feed"], true);
  assert.equal(await page.locator("#fbc-feed-placeholder").count(), 0);
});

test("nothing hideable flashes before settings are loaded", async () => {
  await open("https://www.facebook.com/", {
    settings: { hideStories: false },
    storage: "hold",
  });
  // Page is parsed and painted, settings still pending: stories must not show.
  await assertVisible(["#stories", "#feed"], false);
  await assertVisible(["#region-feed-vi"], true);

  await page.evaluate(() => window.__fbcResolveStorage());
  await settle();
  // User turned Stories hiding off: shown once settings are known.
  await assertVisible(["#stories", "#feed", "#unit-normal"], true);
  await assertVisible(["#unit-ad"], false);
});

test("falls back to defaults if storage never answers", async () => {
  await open("https://www.facebook.com/", { storage: "never" });
  await assertVisible(["#feed"], false);
  await page.waitForFunction(() => document.documentElement.classList.contains("fbc-ready"));
  await settle();
  await assertVisible(["#feed", "#unit-normal"], true);
  await assertVisible(["#stories", "#unit-ad"], false);
});

test("classes are restored if the page rewrites <html class>", async () => {
  await open("https://www.facebook.com/", { settings: { hideRightRail: true } });
  await page.evaluate(() => {
    document.documentElement.className = "__fb-light-mode";
  });
  await settle();
  const classes = await page.evaluate(() => [...document.documentElement.classList]);
  for (const name of ["__fb-light-mode", "fbc-ready", "fbc-hide-stories", "fbc-hide-right-rail", "fbc-on-home"]) {
    assert.ok(classes.includes(name), `<html> should keep class ${name}: ${classes}`);
  }
  await assertVisible(["#stories"], false);
  await assertVisible(["#feed"], true);
});
