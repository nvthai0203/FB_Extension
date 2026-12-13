(() => {
  "use strict";

  const DEFAULT_SETTINGS = globalThis.FBC_DEFAULT_SETTINGS;

  /** Settings toggled purely by CSS via a class on <html>. */
  const CLASS_MAP = {
    hideStories: "fbc-hide-stories",
    hideReels: "fbc-hide-reels",
    hideRightRail: "fbc-hide-right-rail",
    hideChat: "fbc-hide-chat",
    hideHomeFeed: "fbc-hide-home-feed",
    hideGroupsSuggestions: "fbc-hide-groups-suggestions",
    hideWatch: "fbc-hide-watch",
  };
  /** Set on <html> while the current route is the home feed. */
  const HOME_CLASS = "fbc-on-home";

  const HIDDEN_CLASS = "fbc-hidden";
  const HIDDEN_ATTR = "data-fbc-hidden";
  const PLACEHOLDER_ID = "fbc-feed-placeholder";

  const ARTICLE_SEL = 'div[role="article"]';
  const REGION_SEL = 'div[role="region"]';
  const FEED_UNIT_SEL = '[data-pagelet^="FeedUnit"]';

  const SPONSORED_MARKER_SEL =
    '[aria-label="Sponsored"], [aria-label="Được tài trợ"], a[href*="/ads/about"]';
  /** Sponsored labels in EN + VI and a few common languages. */
  const SPONSORED_RE =
    /^(sponsored|được tài trợ|commandité|gesponsert|sponsorizzato|publicidad|sponsorowane)$/i;
  /** Shortest / longest label above; used to skip spans cheaply. */
  const SPONSORED_MIN_LEN = 9;
  const SPONSORED_MAX_LEN = 40;
  /**
   * Upper bound on a span's raw textContent: Facebook pads the "Sponsored"
   * label with hidden filler characters, so textContent can be much longer
   * than the rendered text.
   */
  const SPONSORED_RAW_MAX_LEN = 200;

  const SUGGESTION_HINTS = [
    "suggested for you",
    "gợi ý cho bạn",
    "people you may know",
    "những người bạn có thể biết",
    "suggested groups",
    "nhóm gợi ý",
  ];
  /** Only short headings are checked, so ordinary posts quoting a hint are left alone. */
  const SUGGESTION_HEADING_MAX_LEN = 60;

  let settings = { ...DEFAULT_SETTINGS };
  let ready = false;

  // Work queued by the MutationObserver, processed once per animation frame.
  const pendingAdded = new Set(); // added elements: scan them and their subtree
  const pendingTouched = new Set(); // parents of added nodes: re-check their container
  let fullScanPending = false;
  let scheduled = false;

  const normalize = (text) => text.replace(/\s+/g, " ").trim();

  function isHomePath() {
    const path = location.pathname;
    return path === "/" || path === "/home.php";
  }

  function dynamicHidingEnabled() {
    return settings.hideAds || settings.hideReels || settings.hideGroupsSuggestions;
  }

  function applyRootClasses() {
    const root = document.documentElement;
    if (!root) return;
    for (const [key, className] of Object.entries(CLASS_MAP)) {
      root.classList.toggle(className, Boolean(settings[key]));
    }
    root.classList.toggle(HOME_CLASS, isHomePath());
  }

  // ---------------------------------------------------------------------------
  // DOM helpers
  // ---------------------------------------------------------------------------

  function isTopLevelArticle(article) {
    return !article.parentElement?.closest(ARTICLE_SEL);
  }

  /** Outermost article containing `el` (posts contain comment articles). */
  function topLevelArticleOf(el) {
    let article = el.closest(ARTICLE_SEL);
    if (!article) return null;
    let outer;
    while ((outer = article.parentElement?.closest(ARTICLE_SEL))) article = outer;
    return article;
  }

  /**
   * True if `el` is part of `container` itself rather than of an article
   * nested inside it (e.g. a comment under a post).
   */
  function belongsTo(container, el) {
    const article = el.closest(ARTICLE_SEL);
    return !article || article === container || !container.contains(article);
  }

  function hasOwn(container, selector) {
    for (const el of container.querySelectorAll(selector)) {
      if (belongsTo(container, el)) return true;
    }
    return false;
  }

  /** Element to hide for a post: its feed-unit wrapper if any, to avoid gaps. */
  function hideTargetFor(article) {
    return article.closest(FEED_UNIT_SEL) || article;
  }

  function isAlreadyHidden(el) {
    return Boolean(el.closest(`[${HIDDEN_ATTR}]`));
  }

  function markHidden(el, reason) {
    el.classList.add(HIDDEN_CLASS);
    el.setAttribute(HIDDEN_ATTR, reason);
  }

  function clearDynamicHides() {
    document.querySelectorAll(`[${HIDDEN_ATTR}]`).forEach((el) => {
      el.classList.remove(HIDDEN_CLASS);
      el.removeAttribute(HIDDEN_ATTR);
    });
  }

  // ---------------------------------------------------------------------------
  // Classification (read-only: never mutates the DOM)
  // ---------------------------------------------------------------------------

  function isSponsored(article) {
    if (hasOwn(article, SPONSORED_MARKER_SEL)) return true;

    for (const el of article.querySelectorAll("span, a")) {
      const raw = el.textContent;
      if (!raw || raw.length < SPONSORED_MIN_LEN || raw.length > SPONSORED_RAW_MAX_LEN) {
        continue;
      }
      if (!belongsTo(article, el)) continue;
      // innerText drops the hidden filler characters Facebook inserts.
      const text = normalize(el.innerText ?? raw);
      if (text.length <= SPONSORED_MAX_LEN && SPONSORED_RE.test(text)) return true;
    }
    return false;
  }

  function hasSuggestionHeading(container) {
    for (const el of container.querySelectorAll("h2, h3, h4, span")) {
      const raw = el.textContent;
      if (!raw || raw.length > SUGGESTION_HEADING_MAX_LEN) continue;
      if (!belongsTo(container, el)) continue;
      const text = normalize(raw).toLowerCase();
      if (SUGGESTION_HINTS.some((hint) => text.includes(hint))) return true;
    }
    return false;
  }

  function classifyArticle(article) {
    if (settings.hideAds && isSponsored(article)) return "ads";
    if (settings.hideReels && hasOwn(article, 'a[href*="/reel/"]')) return "reels";
    if (settings.hideGroupsSuggestions && hasSuggestionHeading(article)) {
      return "suggestions";
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Scanning
  // ---------------------------------------------------------------------------

  /** Collect the container(s) around `el` — content often streams into an existing post. */
  function collectAncestors(el, articles, regions) {
    const article = topLevelArticleOf(el);
    if (article) articles.add(article);
    if (settings.hideGroupsSuggestions) {
      const region = el.closest(REGION_SEL);
      if (region) regions.add(region);
    }
  }

  /** Collect `el` itself and every candidate container inside it. */
  function collectSubtree(el, articles, regions) {
    if (el.matches(ARTICLE_SEL) && isTopLevelArticle(el)) articles.add(el);
    for (const article of el.querySelectorAll(ARTICLE_SEL)) {
      if (isTopLevelArticle(article)) articles.add(article);
    }
    if (settings.hideGroupsSuggestions) {
      if (el.matches(REGION_SEL)) regions.add(el);
      el.querySelectorAll(REGION_SEL).forEach((region) => regions.add(region));
    }
  }

  function hideDynamicContent(fullScan) {
    const articles = new Set();
    const regions = new Set();

    if (fullScan) {
      if (document.documentElement) {
        collectSubtree(document.documentElement, articles, regions);
      }
    } else {
      for (const el of pendingTouched) {
        if (el.isConnected) collectAncestors(el, articles, regions);
      }
      for (const el of pendingAdded) {
        if (el.isConnected) collectSubtree(el, articles, regions);
      }
    }

    // Read phase first, then write: interleaving innerText reads with class
    // changes would force a layout per element.
    const toHide = [];
    for (const article of articles) {
      const target = hideTargetFor(article);
      if (isAlreadyHidden(target)) continue;
      const reason = classifyArticle(article);
      if (reason) toHide.push([target, reason]);
    }
    for (const region of regions) {
      if (isAlreadyHidden(region)) continue;
      if (hasSuggestionHeading(region)) toHide.push([region, "suggestions"]);
    }

    for (const [el, reason] of toHide) markHidden(el, reason);
  }

  function syncFeedPlaceholder() {
    const existing = document.getElementById(PLACEHOLDER_ID);
    if (!settings.hideHomeFeed || !isHomePath()) {
      existing?.remove();
      return;
    }

    const feed = document.querySelector('div[role="feed"]');
    if (!feed?.parentElement) return;
    if (existing && existing.nextElementSibling === feed) return;
    existing?.remove();

    const box = document.createElement("div");
    box.id = PLACEHOLDER_ID;
    box.className = "fbc-feed-placeholder";
    box.textContent =
      chrome.i18n?.getMessage("feedPlaceholder") ||
      "Bảng tin đang được ẩn bởi FB Clean. Tắt tùy chọn «Ẩn bảng tin» trong popup để hiện lại.";
    feed.parentElement.insertBefore(box, feed);
  }

  function flush() {
    scheduled = false;
    const fullScan = fullScanPending;
    fullScanPending = false;

    applyRootClasses();
    if (dynamicHidingEnabled()) hideDynamicContent(fullScan);
    pendingAdded.clear();
    pendingTouched.clear();
    syncFeedPlaceholder();
  }

  function scheduleFlush() {
    if (scheduled || !ready) return;
    scheduled = true;
    requestAnimationFrame(flush);
  }

  /** Re-sync after a settings change: unhide everything, then rescan the page. */
  function applyFull() {
    clearDynamicHides();
    fullScanPending = true;
    flush();
  }

  // ---------------------------------------------------------------------------
  // Wiring
  // ---------------------------------------------------------------------------

  const observer = new MutationObserver((mutations) => {
    if (!ready) return;
    for (const mutation of mutations) {
      if (mutation.addedNodes.length === 0) continue;
      if (mutation.target.nodeType === Node.ELEMENT_NODE) {
        pendingTouched.add(mutation.target);
      }
      for (const node of mutation.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) pendingAdded.add(node);
      }
    }
    scheduleFlush();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    let touched = false;
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (key in DEFAULT_SETTINGS) {
        settings[key] = newValue ?? DEFAULT_SETTINGS[key];
        touched = true;
      }
    }
    if (touched && ready) applyFull();
  });

  // Back/forward navigation can change the route without a DOM mutation.
  window.addEventListener("popstate", scheduleFlush);

  // Observe the document itself: at document_start <html> may not exist yet.
  observer.observe(document, { childList: true, subtree: true });

  chrome.storage.sync.get(DEFAULT_SETTINGS, (result) => {
    settings = { ...DEFAULT_SETTINGS, ...result };
    ready = true;
    applyFull();
  });
})();
