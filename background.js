// Draws the countdown on the extension icon: only an extension page may do that, not a page script.
// It keeps nothing and sleeps unless a visible eBay tab reports its timer.
"use strict";

const BADGE_MESSAGE = "EBAY_LAPTOP_HELPER_BADGE";
const DEFAULT_TITLE = chrome.runtime.getManifest().action.default_title;
const COLORS = {
  running: "#17211d",
  refreshing: "#17211d",
  paused: "#6a7069",
  waiting: "#a65f00",
  problem: "#b3261e"
};

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== BADGE_MESSAGE || sender.id !== chrome.runtime.id || !sender.tab) return;
  const tabId = sender.tab.id;
  const text = String(message.text || "").slice(0, 4);
  // The tab may be closed in the meantime.
  const ignore = () => {};
  chrome.action.setBadgeText({ tabId, text }).catch(ignore);
  chrome.action.setTitle({ tabId, title: text && message.title ? String(message.title).slice(0, 200) : DEFAULT_TITLE }).catch(ignore);
  if (!text) return;
  chrome.action.setBadgeBackgroundColor({ tabId, color: COLORS[message.state] || COLORS.running }).catch(ignore);
  chrome.action.setBadgeTextColor?.({ tabId, color: "#ffffff" }).catch(ignore);
});
