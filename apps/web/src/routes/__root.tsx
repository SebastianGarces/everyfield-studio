import type { QueryClient } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRootRouteWithContext, HeadContent, Link, Outlet, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import appCss from "../styles.css?url";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Everyfield Studio" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  component: RootComponent,
  notFoundComponent: () => <p className="p-8 text-muted">Page not found.</p>,
});

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  return (
    <RootDocument>
      <QueryClientProvider client={queryClient}>
        <div className="flex min-h-dvh bg-canvas text-ink">
          <Sidebar />
          <main className="min-w-0 flex-1">
            <div className="flex items-center gap-2 border-b border-line bg-white px-4 py-3 md:hidden">
              <span aria-hidden className="grid size-6 place-items-center rounded-md bg-brand text-xs font-semibold text-white">
                E
              </span>
              <span className="text-sm font-semibold tracking-tight">Everyfield Studio</span>
            </div>
            <Outlet />
          </main>
        </div>
      </QueryClientProvider>
    </RootDocument>
  );
}

function Sidebar() {
  return (
    <aside className="hidden w-60 shrink-0 border-r border-line bg-white px-4 py-5 md:block">
      <div className="mb-8 flex items-center gap-2 px-2">
        <span aria-hidden className="grid size-7 place-items-center rounded-lg bg-brand text-sm font-semibold text-white">
          E
        </span>
        <span className="text-[15px] font-semibold tracking-tight">Everyfield Studio</span>
      </div>
      <nav aria-label="Main" className="space-y-0.5 text-sm">
        <Link
          to="/"
          className="block rounded-md px-2 py-1.5 font-medium text-muted hover:bg-canvas hover:text-ink"
          activeProps={{ className: "bg-canvas !text-ink" }}
        >
          Sermons
        </Link>
      </nav>
    </aside>
  );
}

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
