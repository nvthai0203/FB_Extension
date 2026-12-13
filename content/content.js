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
  /**
   * Set on <html> once settings are loaded. Until then content.css hides every
   * element it can hide (html:not(.fbc-ready) …), so nothing flashes while
   * chrome.storage is read asynchronously.
   */
  const READY_CLASS = "fbc-ready";
  /** If storage never answers, fall back to defaults so the page is not stuck hidden. */
  const SETTINGS_TIMEOUT_MS = 1500;

  const HIDDEN_CLASS = "fbc-hidden";
  const HIDDEN_ATTR = "data-fbc-hidden";
  const PLACEHOLDER_ID = "fbc-feed-placeholder";

  const ARTICLE_SEL = 'div[role="article"]';
  const REGION_SEL = 'div[role="region"]';
  const FEED_SEL = 'div[role="feed"]';
  const FEED_UNIT_SEL = '[data-pagelet^="FeedUnit"]';
  /** A feed item: a FeedUnit pagelet, or any direct child of the feed. */
  const FEED_ITEM_SEL = `${FEED_UNIT_SEL}, ${FEED_SEL} > *`;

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
  const HEADING_MAX_LEN = 60;
  const HEADING_SEL = "h2, h3, h4, span";

  /** Headings of the "Reels and short videos" feed block (exact match, lowercase). */
  const REELS_HEADINGS = new Set([
    "reels",
    "reels and short videos",
    "short videos",
    "reels và video ngắn",
    "video ngắn",
  ]);
  const REEL_LINK_SEL = 'a[href*="/reel/"]';
  /** A block with this many reel links of its own (not in a post) is a Reels carousel. */
  const REELS_BLOCK_MIN_LINKS = 2;

  let settings = { ...DEFAULT_SETTINGS };
  let ready = false;
  let watchingRootClass = false;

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
    // classList.toggle(name, force) is a no-op when the state already matches,
    // so this does not feed back into the attribute observer below.
    for (const [key, className] of Object.entries(CLASS_MAP)) {
      root.classList.toggle(className, Boolean(settings[key]));
    }
    root.classList.toggle(HOME_CLASS, isHomePath());
    root.classList.toggle(READY_CLASS, ready);

    // Re-apply our classes if the page rewrites <html class="…">.
    if (!watchingRootClass) {
      observer.observe(root, { attributes: true, attributeFilter: ["class"] });
      watchingRootClass = true;
    }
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

  /** The feed item (direct feed child or FeedUnit pagelet) containing `el`, if any. */
  function feedItemOf(el) {
    const unit = el.closest(FEED_UNIT_SEL);
    if (unit) return unit;
    if (!el.closest(FEED_SEL)) return null;
    let node = el;
    while (node.parentElement && !node.parentElement.matches(FEED_SEL)) {
      node = node.parentElement;
    }
    return node.parentElement ? node : null;
  }

  function countOwn(container, selector, limit) {
    let count = 0;
    for (const el of container.querySelectorAll(selector)) {
      if (belongsTo(container, el) && ++count >= limit) break;
    }
    return count;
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

  /** True if a short heading-like text of `container` itself satisfies `test`. */
  function hasOwnHeading(container, test) {
    for (const el of container.querySelectorAll(HEADING_SEL)) {
      const raw = el.textContent;
      if (!raw || raw.length > HEADING_MAX_LEN) continue;
      if (!belongsTo(container, el)) continue;
      if (test(normalize(raw).toLowerCase())) return true;
    }
    return false;
  }

  function hasSuggestionHeading(container) {
    return hasOwnHeading(container, (text) =>
      SUGGESTION_HINTS.some((hint) => text.includes(hint))
    );
  }

  /**
   * "Reels and short videos" block: not a post (no role="article"), but a
   * carousel with a Reels heading and/or several reel links of its own.
   */
  function isReelsBlock(container) {
    const label = normalize(container.getAttribute("aria-label") || "").toLowerCase();
    if (REELS_HEADINGS.has(label)) return true;
    if (countOwn(container, REEL_LINK_SEL, REELS_BLOCK_MIN_LINKS) >= REELS_BLOCK_MIN_LINKS) {
      return true;
    }
    return hasOwnHeading(container, (text) => REELS_HEADINGS.has(text));
  }

  function classifyArticle(article) {
    if (settings.hideAds && isSponsored(article)) return "ads";
    if (settings.hideReels && hasOwn(article, REEL_LINK_SEL)) return "reels";
    if (settings.hideGroupsSuggestions && hasSuggestionHeading(article)) {
      return "suggestions";
    }
    return null;
  }

  /** Classify a non-post block: a region or a feed item. */
  function classifyBlock(block) {
    if (settings.hideReels && isReelsBlock(block)) return "reels";
    if (settings.hideGroupsSuggestions && hasSuggestionHeading(block)) return "suggestions";
    return null;
  }

  function blockScanEnabled() {
    return settings.hideReels || settings.hideGroupsSuggestions;
  }

  // ---------------------------------------------------------------------------
  // Scanning
  // ---------------------------------------------------------------------------

  /** Collect the container(s) around `el` — content often streams into an existing post. */
  function collectAncestors(el, articles, blocks) {
    const article = topLevelArticleOf(el);
    if (article) articles.add(article);
    if (blockScanEnabled()) {
      const region = el.closest(REGION_SEL);
      if (region) blocks.add(region);
      const item = feedItemOf(el);
      if (item) blocks.add(item);
    }
  }

  /** Collect `el` itself and every candidate container inside it. */
  function collectSubtree(el, articles, blocks) {
    if (el.matches(ARTICLE_SEL) && isTopLevelArticle(el)) articles.add(el);
    for (const article of el.querySelectorAll(ARTICLE_SEL)) {
      if (isTopLevelArticle(article)) articles.add(article);
    }
    if (blockScanEnabled()) {
      const blockSel = `${REGION_SEL}, ${FEED_ITEM_SEL}`;
      if (el.matches(blockSel)) blocks.add(el);
      el.querySelectorAll(blockSel).forEach((block) => blocks.add(block));
    }
  }

  function hideDynamicContent(fullScan) {
    const articles = new Set();
    const blocks = new Set(); // regions and feed items

    if (fullScan) {
      if (document.documentElement) {
        collectSubtree(document.documentElement, articles, blocks);
      }
    } else {
      for (const el of pendingTouched) {
        if (el.isConnected) collectAncestors(el, articles, blocks);
      }
      for (const el of pendingAdded) {
        if (el.isConnected) collectSubtree(el, articles, blocks);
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
    for (const block of blocks) {
      if (isAlreadyHidden(block) || block.id === PLACEHOLDER_ID) continue;
      const reason = classifyBlock(block);
      if (reason) toHide.push([block, reason]);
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
      if (mutation.type !== "childList" || mutation.addedNodes.length === 0) continue;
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

  function onSettingsLoaded(result) {
    settings = { ...DEFAULT_SETTINGS, ...result };
    ready = true;
    applyFull();
  }

  const fallbackTimer = setTimeout(() => {
    if (!ready) onSettingsLoaded({});
  }, SETTINGS_TIMEOUT_MS);

  try {
    chrome.storage.sync.get(DEFAULT_SETTINGS, (result) => {
      clearTimeout(fallbackTimer);
      onSettingsLoaded(chrome.runtime?.lastError ? {} : result);
    });
  } catch (err) {
    // e.g. "Extension context invalidated" after the extension was reloaded.
    clearTimeout(fallbackTimer);
    onSettingsLoaded({});
  }
})();
