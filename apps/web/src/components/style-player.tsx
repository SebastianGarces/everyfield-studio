import { ClientOnly } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

/**
 * The live style preview, loaded in the browser only (Remotion and the caption fonts need a DOM). Until it loads, the
 * tile shows a dark 9:16 placeholder of the same size, so nothing shifts.
 */
const StylePlayer = lazy(() => import("./caption-player"));

export function LazyStylePlayer(props: React.ComponentProps<typeof StylePlayer>) {
  const placeholder = <div className="shimmer size-full bg-black" aria-hidden />;
  return (
    <ClientOnly fallback={placeholder}>
      <Suspense fallback={placeholder}>
        <StylePlayer {...props} />
      </Suspense>
    </ClientOnly>
  );
}

const CaptionStudioPlayer = lazy(() => import("./caption-studio-player"));

/**
 * The caption editor's frame (`caption-studio-player.tsx`), browser only, with the same placeholder. `ref` (the
 * editor's seek/play/pause handle) passes through as a prop (React 19): keep it that way if this is ever wrapped.
 */
export function LazyCaptionStudioPlayer(props: React.ComponentProps<typeof CaptionStudioPlayer>) {
  const placeholder = <div className="shimmer size-full bg-black" aria-hidden />;
  return (
    <ClientOnly fallback={placeholder}>
      <Suspense fallback={placeholder}>
        <CaptionStudioPlayer {...props} />
      </Suspense>
    </ClientOnly>
  );
}
