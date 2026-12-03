---
title: Hoist Static I/O to Module Level
impact: HIGH
impactDescription: avoids repeated file/network I/O per request
tags: server, io, performance, server-routes, bun
---

## Hoist Static I/O to Module Level

**Impact: HIGH (avoids repeated file/network I/O per request)**

When loading static assets (fonts, logos, watermarks, encoding presets, templates) in server routes, server functions or workers, hoist the I/O to module level. Module-level code runs once when the module is first imported, not on every request or job.

**Incorrect (reads the watermark and font on every render job):**

```typescript
// server/render-thumbnail.ts
export async function renderThumbnail(clip: Clip) {
  // Runs on EVERY call - expensive!
  const font = await Bun.file('assets/fonts/Inter.ttf').arrayBuffer()
  const watermark = await Bun.file('assets/images/watermark.png').arrayBuffer()

  return drawThumbnail({ clip, font, watermark })
}
```

**Correct (loads once at module initialization):**

```typescript
// server/render-thumbnail.ts

// Module-level: starts ONCE when the module is first imported
const fontData = Bun.file('assets/fonts/Inter.ttf').arrayBuffer()
const watermarkData = Bun.file('assets/images/watermark.png').arrayBuffer()

export async function renderThumbnail(clip: Clip) {
  // Await the already-started promises
  const [font, watermark] = await Promise.all([fontData, watermarkData])
  return drawThumbnail({ clip, font, watermark })
}
```

**Correct (synchronous fs at module level):**

```typescript
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Synchronous read at module level - blocks only during module init
const fontData = readFileSync(join(import.meta.dir, '../assets/fonts/Inter.ttf'))
```

**Incorrect (reads config on every call):**

```typescript
import fs from 'node:fs/promises'

export async function processRequest(data: Data) {
  const config = JSON.parse(
    await fs.readFile('./config.json', 'utf-8')
  )
  const template = await fs.readFile('./template.html', 'utf-8')

  return render(template, data, config)
}
```

**Correct (hoists config and template to module level):**

```typescript
import fs from 'node:fs/promises'

const configPromise = fs
  .readFile('./config.json', 'utf-8')
  .then(JSON.parse)
const templatePromise = fs.readFile('./template.html', 'utf-8')

export async function processRequest(data: Data) {
  const [config, template] = await Promise.all([
    configPromise,
    templatePromise,
  ])

  return render(template, data, config)
}
```

When to use this pattern:

- Fonts and images for generated thumbnails, title cards or social preview images
- Static logos, icons, or watermarks
- Configuration and encoding presets that don't change at runtime
- Email or caption templates
- Any static asset that's the same across all requests

When not to use this pattern:

- Assets that vary per request or user
- Files that may change during runtime (use caching with TTL instead)
- Large files that would consume too much memory if kept loaded (source videos: stream them)
- Sensitive data that shouldn't persist in memory

A long-running Bun server or worker loads these once per process and reuses them for every request and job until the process restarts.
