---
title: Avoid Duplicate Data in Serialized Payloads
impact: LOW
impactDescription: reduces network payload by avoiding duplicate serialization
tags: server, loaders, server-functions, serialization, payload
---

## Avoid Duplicate Data in Serialized Payloads

**Impact: LOW (reduces network payload by avoiding duplicate serialization)**

Whatever a route loader or server function returns is serialized: into the HTML for the server render, and into the response for client navigations. Returning the same data twice in different shapes (raw and sorted, all and filtered) sends it twice. Return it once and derive the other shape on the client.

**Incorrect (duplicates the array):**

```tsx
loader: async ({ params }) => {
  const speakers = await getSpeakers(params.workspaceId)
  // Sends every name twice
  return { speakers, speakersSorted: speakers.toSorted(byName) }
}
```

**Correct (sends it once):**

```tsx
loader: async ({ params }) => {
  return { speakers: await getSpeakers(params.workspaceId) }
}

function SpeakerPicker() {
  const { speakers } = Route.useLoaderData()
  const sorted = useMemo(() => speakers.toSorted(byName), [speakers])
}
```

**More examples:**

```tsx
// ❌ Bad
return { clips, publishedClips: clips.filter(c => c.published) }
return { sermon, sermonTitle: sermon.title }

// ✅ Good
return { clips }
return { sermon }
// Filter and destructure on the client
```

**Exception:** Return derived data when the transformation is expensive or the client doesn't need the original.

See also [Minimize Data Crossing the Server/Client Boundary](./server-serialization.md).
