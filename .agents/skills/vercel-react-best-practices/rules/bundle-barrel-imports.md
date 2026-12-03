---
title: Avoid Barrel File Imports
impact: CRITICAL
impactDescription: 200-800ms import cost, slow builds
tags: bundle, imports, tree-shaking, barrel-files, performance
---

## Avoid Barrel File Imports

Import directly from source files instead of barrel files to avoid loading thousands of unused modules. **Barrel files** are entry points that re-export multiple modules (e.g., `index.js` that does `export * from './module'`).

Popular icon and component libraries can have **up to 10,000 re-exports** in their entry file. For many React packages, **it takes 200-800ms just to import them**, affecting both development speed and server cold starts.

**Why tree-shaking doesn't help:** When a library is marked as external (not bundled, as is common for SSR dependencies), the bundler can't optimize it and the server runtime loads the whole entry. If you bundle it to enable tree-shaking, builds become slower analyzing the entire module graph.

**Incorrect (imports entire library):**

```tsx
import { Check, X, Menu } from 'lucide-react'
// Loads 1,583 modules in an unbundled server import

import { Button, TextField } from '@mui/material'
// Loads 2,225 modules
```

**Correct - Direct imports:**

```tsx
import Button from '@mui/material/Button'
import TextField from '@mui/material/TextField'
// Loads only what you use
```

> **TypeScript warning:** Some libraries (notably `lucide-react`) don't ship `.d.ts` files for their deep import paths. Importing from `lucide-react/dist/esm/icons/check` resolves to an implicit `any` type, causing errors under `strict` or `noImplicitAny`. Verify the library exports types for its subpaths before using direct imports; if it doesn't, keep the named import and check that the production client bundle tree-shakes it (Vite/Rollup usually does for ESM packages with `sideEffects: false`).

Vite pre-bundles dependencies in development, which hides much of the dev-time cost; the server-side import cost and the build-time cost remain. Measure with a bundle visualizer before and after.

**In your own code:** don't add `index.ts` files that re-export a whole feature folder. Import from the file that defines the thing.

Libraries commonly affected: `lucide-react`, `@mui/material`, `@mui/icons-material`, `@tabler/icons-react`, `react-icons`, `@headlessui/react`, `@radix-ui/react-*`, `lodash`, `ramda`, `date-fns`, `rxjs`, `react-use`.

Reference: [How we optimized package imports (Vercel blog, background on barrel-file cost)](https://vercel.com/blog/how-we-optimized-package-imports-in-next-js)
