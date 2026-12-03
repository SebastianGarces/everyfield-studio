---
title: Respond First, Then Hand Off Non-Blocking Work
impact: MEDIUM
impactDescription: faster response times
tags: server, async, logging, analytics, side-effects, jobs
---

## Respond First, Then Hand Off Non-Blocking Work

Work that the user does not wait for (analytics, audit logs, notifications, cache warming, thumbnail or transcript generation) should not delay the response. Send the response, and hand the work to something that runs after it.

Pick the hand-off by how much a lost run costs:

- **Must happen** (transcode, publish to a platform, send a notification): write a job row in the same Postgres transaction as the mutation, and let a worker pick it up. The job survives a crash or restart and can be retried idempotently.
- **Best effort** (a debug log, a metric): start the promise without awaiting it and attach a `.catch`. This works on a long-running Bun server, where the process outlives the request, but it is lost if the process stops.

**Incorrect (blocks response):**

```typescript
export async function publishClip(request: Request) {
  const input = await request.json()
  await db.clips.markPublishing(input.clipId)

  // The user waits for every side effect
  await uploadToPlatform(input.clipId, input.target)
  await logUserAction({ action: 'publish', clipId: input.clipId })

  return Response.json({ status: 'publishing' })
}
```

**Correct (durable job for required work, fire-and-forget for best effort):**

```typescript
export async function publishClip(request: Request) {
  const input = await request.json()

  await db.transaction(async tx => {
    await tx.clips.markPublishing(input.clipId)
    // The worker uploads; the job row commits with the state change
    await tx.jobs.enqueue('publish-clip', { clipId: input.clipId, target: input.target })
  })

  // Best effort: never awaited, never allowed to reject unhandled
  void logUserAction({ action: 'publish', clipId: input.clipId }).catch(reportError)

  return Response.json({ status: 'publishing' })
}
```

The response is sent as soon as the state change commits. The UI reads the job's progress through a query instead of waiting on the request.

**Common use cases:**

- Analytics tracking and audit logging
- Sending notifications
- Transcoding, clipping, thumbnails, transcripts
- Publishing to external platforms
- Cache invalidation and cleanup tasks

**Important notes:**

- A fire-and-forget promise has no retry and no record; use a job for anything a user would notice missing.
- Make job handlers idempotent: a job can run twice after a crash.
