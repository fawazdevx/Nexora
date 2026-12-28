export const NAVIGATE_EVENT = "nexora:navigate";

function normalizePath(pathname: string) {
  return pathname.replace(/\/+$/, "") || "/";
}

export function currentPath() {
  return normalizePath(window.location.pathname);
}

export function navigateTo(href: string) {
  if (currentPath() !== href) {
    window.history.pushState({}, "", href);
  }
  window.dispatchEvent(new CustomEvent(NAVIGATE_EVENT, {detail: {href}}));
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function readNavigationPath(event: Event) {
  if (event instanceof CustomEvent && typeof event.detail?.href === "string") {
    // Route on the path only; query strings and hashes stay in the URL for the page to read.
    return normalizePath(new URL(event.detail.href, window.location.origin).pathname);
  }
  return currentPath();
}
