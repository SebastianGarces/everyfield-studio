---
title: Deduplicate Global Event Listeners
impact: LOW
impactDescription: single listener for N components
tags: client, event-listeners, subscription, use-sync-external-store
---

## Deduplicate Global Event Listeners

Share one global event listener across component instances instead of adding one per instance.

**Incorrect (N instances = N listeners):**

```tsx
function useKeyboardShortcut(key: string, callback: () => void) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.metaKey && e.key === key) {
        callback()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [key, callback])
}
```

When using the `useKeyboardShortcut` hook multiple times, each instance will register a new listener.

**Correct (N instances = 1 listener):**

```tsx
// Module-level registry: one window listener, attached while anyone listens
const keyCallbacks = new Map<string, Set<() => void>>()

function onKeydown(e: KeyboardEvent) {
  if (e.metaKey) keyCallbacks.get(e.key)?.forEach(cb => cb())
}

function subscribe(key: string, callback: () => void) {
  if (keyCallbacks.size === 0) window.addEventListener('keydown', onKeydown)
  const set = keyCallbacks.get(key) ?? new Set()
  set.add(callback)
  keyCallbacks.set(key, set)

  return () => {
    set.delete(callback)
    if (set.size === 0) keyCallbacks.delete(key)
    if (keyCallbacks.size === 0) window.removeEventListener('keydown', onKeydown)
  }
}

function useKeyboardShortcut(key: string, callback: () => void) {
  useEffect(() => subscribe(key, callback), [key, callback])
}

function ClipEditor() {
  // Multiple shortcuts share the same listener
  useKeyboardShortcut('i', () => { /* set in-point */ })
  useKeyboardShortcut('o', () => { /* set out-point */ })
  // ...
}
```

For a shared value derived from a global event (online status, window size, media query), use `useSyncExternalStore` with one module-level `subscribe` in the same way.
