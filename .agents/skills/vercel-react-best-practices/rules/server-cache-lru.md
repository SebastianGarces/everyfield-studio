---
title: Cross-Request LRU Caching
impact: HIGH
impactDescription: caches across requests
tags: server, cache, lru, cross-request
---

## Cross-Request LRU Caching

Per-request deduplication only lives for one request. For data shared across sequential requests (the user opens a sermon, then its clips, then its transcript), use an LRU cache.

**Implementation:**

```typescript
import { LRUCache } from 'lru-cache'

const cache = new LRUCache<string, Sermon>({
  max: 1000,
  ttl: 5 * 60 * 1000  // 5 minutes
})

export async function getSermon(id: string) {
  const cached = cache.get(id)
  if (cached) return cached

  const sermon = await db.sermons.find(id)
  if (sermon) cache.set(id, sermon)
  return sermon
}

// Request 1: DB query, result cached
// Request 2: cache hit, no DB query
```

Use when sequential user actions hit multiple endpoints needing the same data within seconds.

**On a long-running Bun server:** the process serves many requests, so an in-process LRU is shared by all of them with no external store. Invalidate the entry on every write to that record, or keep the TTL short enough that staleness is harmless.

**With several server processes or workers:** each has its own cache. Use a shared store (Postgres, or Redis if one is added) when a stale read in one process would be visible to users.

Never cache per-user data under a key that does not include the user or workspace.

Reference: [https://github.com/isaacs/node-lru-cache](https://github.com/isaacs/node-lru-cache)
