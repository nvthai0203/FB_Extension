/**
 * Default settings shared by the content script and the popup.
 * Loaded as a classic script (no modules) so it can be listed in
 * manifest.json "content_scripts" and included in popup.html.
 */
globalThis.FBC_DEFAULT_SETTINGS = Object.freeze({
  hideStories: true,
  hideAds: true,
  hideReels: false,
  hideRightRail: false,
  hideChat: false,
  hideHomeFeed: false,
  hideGroupsSuggestions: false,
  hideWatch: false,
});
