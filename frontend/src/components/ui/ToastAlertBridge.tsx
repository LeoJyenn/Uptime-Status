import { useLayoutEffect } from 'react';
import { toast } from './ToastHost';

const RECENT_NOTICE_MS = 2500;
const recentNotices = new Map<string, number>();

function textOf(element: Element): string {
  const clone = element.cloneNode(true) as Element;
  clone.querySelectorAll('svg, [aria-hidden="true"], button, a').forEach((node) => node.remove());
  return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function isWarning(element: Element): boolean {
  const className = typeof (element as HTMLElement).className === 'string'
    ? (element as HTMLElement).className
    : '';
  return /warning|amber|yellow/i.test(className);
}

function announce(element: Element, seen: WeakMap<Element, string>) {
  if (!(element instanceof HTMLElement)) return;
  const message = textOf(element);
  if (!message || seen.get(element) === message) return;
  seen.set(element, message);

  const now = Date.now();
  const last = recentNotices.get(message) ?? 0;
  if (now - last < RECENT_NOTICE_MS) {
    element.dataset.toastBridged = 'true';
    element.style.display = 'none';
    return;
  }
  recentNotices.set(message, now);

  // Preserve a retry button when an inline error provides one. Calling it from
  // the toast action keeps the request/event handling in the original owner.
  const retry = Array.from(element.querySelectorAll<HTMLButtonElement>('button'))
    .find((button) => !button.disabled && button.textContent?.trim());
  const options = retry
    ? { action: { label: retry.textContent!.trim(), onClick: () => retry.click() } }
    : undefined;
  if (isWarning(element)) toast.warning(message, options);
  else toast.error(message, options);

  // The toast is now the only visible notice. Keep the original node mounted so
  // React state and any retry handler continue to work without a render-time
  // toast call.
  element.dataset.toastBridged = 'true';
  element.style.display = 'none';
}

/** Converts legacy role=alert nodes into the shared ToastHost after commit. */
export function ToastAlertBridge() {
  useLayoutEffect(() => {
    const seen = new WeakMap<Element, string>();
    const scan = (root: ParentNode) => {
      if (root instanceof Element && root.matches('[role="alert"], [aria-live="assertive"]')) announce(root, seen);
      root.querySelectorAll?.('[role="alert"], [aria-live="assertive"]').forEach((node) => announce(node, seen));
    };

    scan(document.body);
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'characterData') {
          const parent = mutation.target.parentElement?.closest('[role="alert"], [aria-live="assertive"]');
          if (parent) announce(parent, seen);
        }
        mutation.addedNodes.forEach((node) => {
          if (node instanceof Element) scan(node);
          const parent = node.parentElement?.closest('[role="alert"], [aria-live="assertive"]');
          if (parent) announce(parent, seen);
        });
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);

  return null;
}
