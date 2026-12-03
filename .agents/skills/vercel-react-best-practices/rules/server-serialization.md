---
title: Minimize Data Crossing the Server/Client Boundary
impact: HIGH
impactDescription: reduces data transfer size
tags: server, loaders, server-functions, serialization, payload
---

## Minimize Data Crossing the Server/Client Boundary

Route loader results and server function return values are serialized into the HTML response (for the server render and hydration) and into every client-navigation response. That payload directly affects page weight and load time, so **size matters a lot**. Return only the fields the client uses.

This matters most for wide rows: a sermon row with its full transcript, word-level timings or encoding metadata can be hundreds of kilobytes.

**Incorrect (serializes every column, including the transcript):**

```tsx
export const Route = createFileRoute('/sermons/$sermonId')({
  loader: ({ params }) => db.sermons.find(params.sermonId), // 40 columns + transcript
  component: SermonHeader,
})

function SermonHeader() {
  const sermon = Route.useLoaderData()
  return <h1>{sermon.title}</h1> // uses 1 field
}
```

**Correct (serializes only what the view needs):**

```tsx
export const Route = createFileRoute('/sermons/$sermonId')({
  loader: async ({ params }) => {
    const sermon = await db.sermons.find(params.sermonId)
    return { title: sermon.title, durationMs: sermon.durationMs }
  },
  component: SermonHeader,
})
```

Select the columns in the query rather than trimming afterwards, so the database does not read them either. Load heavy data (the transcript, waveform peaks) on the screen that shows it, ideally paginated or streamed.
