---
title: Dynamic Imports for Heavy Components
impact: CRITICAL
impactDescription: directly affects TTI and LCP
tags: bundle, dynamic-import, code-splitting, react-lazy, tanstack-router
---

## Dynamic Imports for Heavy Components

Lazy-load large components that are not needed on initial render. Use `React.lazy` with a `Suspense` boundary for components, and let TanStack Router split route components (its `autoCodeSplitting` bundler option, or `*.lazy.tsx` route files with `createLazyFileRoute`).

**Incorrect (the waveform editor bundles with the main chunk):**

```tsx
import { WaveformEditor } from './waveform-editor'

function ClipPanel({ clipId }: { clipId: string }) {
  return <WaveformEditor clipId={clipId} />
}
```

**Correct (the editor loads on demand):**

```tsx
import { lazy, Suspense } from 'react'

const WaveformEditor = lazy(() =>
  import('./waveform-editor').then(m => ({ default: m.WaveformEditor }))
)

function ClipPanel({ clipId }: { clipId: string }) {
  return (
    <Suspense fallback={<EditorSkeleton />}>
      <WaveformEditor clipId={clipId} />
    </Suspense>
  )
}
```

If a component touches browser-only APIs (`window`, `AudioContext`, a video element's media APIs), keep it out of the server render: render it only after mount or behind a client-only boundary, so the server does not import it.
