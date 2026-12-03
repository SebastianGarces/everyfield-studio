---
title: Parallel Data Fetching in Route Loaders
impact: CRITICAL
impactDescription: eliminates server-side waterfalls
tags: server, loaders, tanstack-router, parallel-fetching, composition
---

## Parallel Data Fetching in Route Loaders

Fetch everything a page needs in parallel, before rendering. TanStack Router runs the loaders of all matched routes (parent and child) in parallel, so put each route's data in its own loader instead of fetching inside components as they render.

**Incorrect (the sidebar waits for the header's fetch, which waits for render):**

```tsx
function SermonPage() {
  const { data: header } = useSuspenseQuery(sermonHeaderQuery(id))
  return (
    <div>
      <div>{header.title}</div>
      <ClipSidebar />  {/* starts fetching only after the header resolves */}
    </div>
  )
}

function ClipSidebar() {
  const { data: clips } = useSuspenseQuery(clipsQuery(id))
  return <nav>{clips.map(renderClip)}</nav>
}
```

**Correct (both fetch simultaneously in the loader):**

```tsx
export const Route = createFileRoute('/sermons/$sermonId')({
  loader: ({ context: { queryClient }, params: { sermonId } }) =>
    Promise.all([
      queryClient.ensureQueryData(sermonHeaderQuery(sermonId)),
      queryClient.ensureQueryData(clipsQuery(sermonId)),
    ]),
  component: SermonPage,
})
```

The components keep their `useSuspenseQuery` calls; they now read from a warm cache.

**Alternative (stream the slow part):** await only what the first paint needs, and start the rest without awaiting it so it fills in behind a `Suspense` boundary:

```tsx
loader: async ({ context: { queryClient }, params: { sermonId } }) => {
  // Start the slow query, don't await it
  queryClient.prefetchQuery(transcriptQuery(sermonId))
  await queryClient.ensureQueryData(sermonHeaderQuery(sermonId))
}
```

Sibling components that each suspend on their own query also fetch in parallel; the waterfall comes from nesting a fetching component inside another one that must resolve first.
