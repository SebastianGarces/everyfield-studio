---
title: Avoid Shared Module State for Request Data
impact: HIGH
impactDescription: prevents concurrency bugs and request data leaks
tags: server, ssr, concurrency, security, state
---

## Avoid Shared Module State for Request Data

For server functions, route loaders, and components rendered during SSR, avoid using mutable module-level variables to share request-scoped data. A Bun server handles many requests concurrently in the same process. If one render writes to shared module state and another render reads it, you can get race conditions, cross-request contamination, and security bugs where one user's data appears in another user's response.

Treat module scope on the server as process-wide shared memory, not request-local state.

**Incorrect (request data leaks across concurrent requests):**

```tsx
let currentUser: User | null = null

export const getDashboard = createServerFn().handler(async () => {
  currentUser = await readSessionUser()
  const sermons = await db.sermons.recent() // awaits: another request can run here
  return { sermons, owner: currentUser?.name }
})
```

If two requests overlap, request A sets `currentUser`, then request B overwrites it while A is still awaiting the query, and A returns B's user.

**Correct (keep request data local to the call):**

```tsx
export const getDashboard = createServerFn().handler(async () => {
  const user = await readSessionUser()
  const sermons = await db.sermons.recent()
  return { sermons, owner: user?.name }
})
```

Pass request data down as arguments or through router context, or use a request-scoped `AsyncLocalStorage` store (see [Per-Request Deduplication](./server-cache-react.md)).

Safe exceptions:

- Immutable static assets or config loaded once at module scope
- Shared caches intentionally designed for cross-request reuse and keyed correctly
- Process-wide singletons that do not store request- or user-specific mutable data

For static assets and config, see [Hoist Static I/O to Module Level](./server-hoist-static-io.md).
