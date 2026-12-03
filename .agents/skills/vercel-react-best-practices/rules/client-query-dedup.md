---
title: Use TanStack Query for Automatic Deduplication
impact: MEDIUM-HIGH
impactDescription: automatic deduplication
tags: client, tanstack-query, deduplication, data-fetching
---

## Use TanStack Query for Automatic Deduplication

TanStack Query dedupes requests, caches results, and revalidates across component instances that use the same query key.

**Incorrect (no deduplication, each instance fetches):**

```tsx
function ClipList({ sermonId }: { sermonId: string }) {
  const [clips, setClips] = useState([])
  useEffect(() => {
    fetch(`/api/sermons/${sermonId}/clips`)
      .then(r => r.json())
      .then(setClips)
  }, [sermonId])
}
```

**Correct (multiple instances share one request):**

```tsx
import { queryOptions, useQuery } from '@tanstack/react-query'

export const clipsQuery = (sermonId: string) =>
  queryOptions({
    queryKey: ['sermons', sermonId, 'clips'],
    queryFn: () => fetchClips(sermonId),
  })

function ClipList({ sermonId }: { sermonId: string }) {
  const { data: clips } = useQuery(clipsQuery(sermonId))
}
```

Define each query once with `queryOptions` and reuse it in components and in route loaders (`context.queryClient.ensureQueryData(clipsQuery(id))`), so the loader's fetch and the component's read share one cache entry.

**For data that never changes during a session:**

```tsx
const { data } = useQuery({ ...encodingPresetsQuery, staleTime: Infinity })
```

**For mutations:**

```tsx
import { useMutation, useQueryClient } from '@tanstack/react-query'

function PublishButton({ clipId, sermonId }: { clipId: string; sermonId: string }) {
  const queryClient = useQueryClient()
  const { mutate } = useMutation({
    mutationFn: () => publishClip({ data: { clipId } }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['sermons', sermonId, 'clips'] }),
  })
  return <button onClick={() => mutate()}>Publish</button>
}
```

Invalidate the narrowest key that changed, not the whole cache.

Reference: [https://tanstack.com/query/latest](https://tanstack.com/query/latest)
