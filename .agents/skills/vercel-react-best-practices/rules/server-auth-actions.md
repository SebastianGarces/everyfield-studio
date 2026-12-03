---
title: Authenticate Server Functions Like API Routes
impact: CRITICAL
impactDescription: prevents unauthorized access to server mutations
tags: server, server-functions, tanstack-start, authentication, security, authorization
---

## Authenticate Server Functions Like API Routes

**Impact: CRITICAL (prevents unauthorized access to server mutations)**

TanStack Start server functions (`createServerFn`) are exposed as HTTP endpoints, just like API routes. Anyone can call them directly, without going through the route or component that normally calls them. Always verify authentication and authorization **inside** each server function (or in middleware attached to it). Do not rely on a route's `beforeLoad` guard, a hidden button, or a page-level check.

**Incorrect (no authentication check):**

```typescript
import { createServerFn } from '@tanstack/react-start'

export const deleteSermon = createServerFn({ method: 'POST' })
  .inputValidator((id: string) => id)
  .handler(async ({ data: sermonId }) => {
    // Anyone can call this! No auth check
    await db.sermons.delete(sermonId)
    return { success: true }
  })
```

**Correct (authentication and authorization inside the function):**

```typescript
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireSession } from '@/server/auth'

const DeleteSermon = z.object({ sermonId: z.string().uuid() })

export const deleteSermon = createServerFn({ method: 'POST' })
  // Validate input first: it crosses a network boundary
  .inputValidator((input: unknown) => DeleteSermon.parse(input))
  .handler(async ({ data }) => {
    // Then authenticate
    const session = await requireSession()

    // Then authorize against the resource, not just the role
    const sermon = await db.sermons.find(data.sermonId)
    if (!sermon || sermon.workspaceId !== session.workspaceId) {
      throw new Error('Not found')
    }
    if (!session.can('sermon:delete')) {
      throw new Error('Forbidden')
    }

    // Finally perform the mutation
    await db.sermons.delete(data.sermonId)
    return { success: true }
  })
```

The input-validator method is `.inputValidator` in current TanStack Start releases (`.validator` in older ones); check the installed version. If several functions share the same session check, put it in server-function middleware and attach the middleware to each function, so the check still runs on a direct call.

The same rule holds for plain server routes and Bun request handlers: every handler that reads or changes data checks who is calling.
