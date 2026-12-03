---
title: Per-Request Deduplication
impact: MEDIUM
impactDescription: deduplicates within request
tags: server, cache, deduplication, async-local-storage, loaders
---

## Per-Request Deduplication

When several parts of one request need the same data (the current session, the workspace, a sermon record), load it once per request.

`React.cache()` only memoizes inside React Server Components. A TanStack Start app without RSC gets no deduplication from it, so dedupe explicitly:

1. **Prefer loading once and passing it down.** Read the session in middleware or the root route's `beforeLoad`, put it on the router context, and read it from context in child routes. One read, no cache to reason about.
2. **When many unrelated server helpers need it, use a request-scoped memo** built on `AsyncLocalStorage` (available in Bun and Node).

**Request-scoped memo:**

```typescript
import { AsyncLocalStorage } from 'node:async_hooks'

const requestCache = new AsyncLocalStorage<Map<string, Promise<unknown>>>()

// Wrap each request once, at the server entry or in request middleware
export function withRequestCache<T>(run: () => Promise<T>) {
  return requestCache.run(new Map(), run)
}

export function perRequest<T>(key: string, load: () => Promise<T>): Promise<T> {
  const store = requestCache.getStore()
  if (!store) return load() // outside a request: no caching
  if (!store.has(key)) store.set(key, load())
  return store.get(key) as Promise<T>
}

export const getCurrentUser = () =>
  perRequest('current-user', async () => {
    const session = await readSession()
    return session ? db.users.find(session.userId) : null
  })
```

Within a single request, multiple calls to `getCurrentUser()` run the query once. The cache dies with the request, so one user's data never reaches another request.

**Use primitive keys:**

Build cache keys from primitives (`user:${id}`), not object identity. Objects created inline differ on every call and never hit the cache.

**On the client,** TanStack Query already dedupes identical query keys across components; see [Use TanStack Query for Automatic Deduplication](./client-query-dedup.md).
