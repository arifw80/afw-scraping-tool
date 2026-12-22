/**
 * Cross-browser WebExtension API wrapper (Chrome MV3 + Firefox MV3).
 * Exposes a consistent Promise-based `ext` namespace.
 */
export const ext = typeof globalThis.browser !== 'undefined' && globalThis.browser.runtime
  ? globalThis.browser
  : globalThis.chrome;

export const isFirefox = typeof globalThis.browser !== 'undefined' &&
  typeof navigator !== 'undefined' &&
  /Firefox/i.test(navigator.userAgent);

/**
 * Safely send a message to the background script and return a Promise.
 */
export function sendRuntimeMessage(message) {
  return new Promise((resolve, reject) => {
    try {
      const maybePromise = ext.runtime.sendMessage(message, (response) => {
        const err = ext.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
        } else {
          resolve(response);
        }
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve, reject);
      }
    } catch (e) {
      reject(e);
    }
  });
}

/**
 * Safely send a message to a specific tab's content script.
 */
export function sendTabMessage(tabId, message, options) {
  return new Promise((resolve, reject) => {
    try {
      const args = options ? [tabId, message, options] : [tabId, message];
      const maybePromise = ext.tabs.sendMessage(...args, (response) => {
        const err = ext.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
        } else {
          resolve(response);
        }
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve, reject);
      }
    } catch (e) {
      reject(e);
    }
  });
}

/**
 * Get the active tab in the current window.
 */
export async function getActiveTab() {
  const tabs = await ext.tabs.query({ active: true, currentWindow: true });
  return tabs && tabs[0] ? tabs[0] : null;
}

/**
 * Storage helpers wrapping chrome.storage.local / browser.storage.local.
 */
export async function storageGet(keys) {
  return ext.storage.local.get(keys);
}

export async function storageSet(items) {
  return ext.storage.local.set(items);
}
