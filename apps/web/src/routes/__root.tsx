import type { QueryClient } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import { PublicShell } from "@studio/public-pages";
import { createRootRouteWithContext, HeadContent, Link, Outlet, redirect, Scripts, useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Icon } from "../components/ui";
import { isPublicPath, needsAgreement } from "../lib/agreement";
import { AGREEMENT_VERSION, readAgreement } from "../lib/copy";
import appCss from "../styles.css?url";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Everyfield Studio" },
      { name: "theme-color", content: "#101012" },
    ],
    links: [
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      { rel: "stylesheet", href: "https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,400..700&family=JetBrains+Mono:wght@400;500&display=swap" },
      { rel: "stylesheet", href: appCss },
    ],
  }),
  // Nobody uses Studio before agreeing to the privacy policy and terms; those two pages stay open to everyone.
  beforeLoad: ({ location }) => {
    if (needsAgreement(location.pathname, readAgreement(), AGREEMENT_VERSION)) {
      throw redirect({ to: "/agree", search: { next: location.href } });
    }
  },
  component: RootComponent,
  notFoundComponent: () => <p className="p-8 text-muted">Page not found.</p>,
});

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const pathname = useLocation({ select: (l) => l.pathname });
  return (
    <RootDocument>
      <QueryClientProvider client={queryClient}>{isPublicPath(pathname) ? <PublicLayout agreeing={pathname.startsWith("/agree")} /> : <AppLayout />}</QueryClientProvider>
    </RootDocument>
  );
}

/** Privacy, Terms and the agreement: the public site's header and footer, no editor navigation. */
function PublicLayout({ agreeing }: { agreeing: boolean }) {
  return (
    <PublicShell
      aside={
        agreeing ? null : (
          <a href="/" className="btn-ghost -mr-3">
            Open Studio
          </a>
        )
      }
    >
      <Outlet />
    </PublicShell>
  );
}

function AppLayout() {
  return (
    <div className="flex min-h-dvh bg-canvas text-ink">
      <Sidebar />
      <main className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3 md:hidden">
          <Link to="/" className="flex items-center gap-2">
            <Mark />
            <span className="text-sm font-semibold tracking-tight">Everyfield Studio</span>
          </Link>
          <div className="flex items-center gap-1">
            <Link to="/settings/branding" className="btn-ghost size-9 p-0" aria-label="Settings: Branding" data-testid="nav-branding-mobile">
              <Icon name="sparkle" />
            </Link>
            <Link to="/settings/connections" className="btn-ghost size-9 p-0" aria-label="Settings: Connections">
              <Icon name="sliders" />
            </Link>
            <Link to="/upload" className="btn-create px-3.5 py-1.5">
              <Icon name="upload" className="size-3.5" />
              Upload
            </Link>
          </div>
        </div>
        <Outlet />
        <LegalLinks className="flex justify-center gap-5 border-t border-line px-4 py-5 md:hidden" />
      </main>
    </div>
  );
}

function Mark() {
  return <span aria-hidden className="grain bg-ember size-7 shrink-0 overflow-hidden rounded-lg" />;
}

const NAV_LINK = "flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium text-muted transition-colors duration-150 hover:bg-white/[0.06] hover:text-ink";

function Sidebar() {
  return (
    <aside className="sticky top-0 hidden h-dvh w-56 shrink-0 flex-col border-r border-line bg-canvas px-3 py-5 md:flex">
      <Link to="/" className="mb-7 flex items-center gap-2.5 px-2">
        <Mark />
        <span className="text-[15px] font-semibold tracking-tight">Everyfield Studio</span>
      </Link>
      <Link to="/upload" className="btn-create mb-5 w-full py-2.5" data-testid="nav-upload">
        <Icon name="upload" className="size-4" />
        Upload sermon
      </Link>
      <nav aria-label="Main" className="space-y-0.5">
        <Link to="/" className={NAV_LINK} activeOptions={{ exact: true }} activeProps={{ className: "bg-white/[0.07] !text-ink" }}>
          <Icon name="library" />
          Sermons
        </Link>
        <p id="nav-settings" className="px-3 pt-6 pb-1.5 text-xs font-medium text-faint">
          Settings
        </p>
        <Link to="/settings/connections" aria-describedby="nav-settings" className={NAV_LINK} activeProps={{ className: "bg-white/[0.07] !text-ink" }} data-testid="nav-connections">
          <Icon name="plug" />
          Connections
        </Link>
        <Link to="/settings/church" aria-describedby="nav-settings" className={NAV_LINK} activeProps={{ className: "bg-white/[0.07] !text-ink" }} data-testid="nav-church">
          <Icon name="home" />
          Church
        </Link>
        <Link to="/settings/branding" aria-describedby="nav-settings" className={NAV_LINK} activeProps={{ className: "bg-white/[0.07] !text-ink" }} data-testid="nav-branding">
          <Icon name="sparkle" />
          Branding
        </Link>
      </nav>
      <LegalLinks className="mt-auto flex gap-4 px-3" />
    </aside>
  );
}

/** Privacy and Terms, always one click away inside the app. */
function LegalLinks({ className }: { className: string }) {
  return (
    <nav aria-label="Legal" className={`text-xs ${className}`}>
      <Link to="/privacy" className="text-faint transition-colors duration-150 hover:text-ink" data-testid="nav-privacy">
        Privacy
      </Link>
      <Link to="/terms" className="text-faint transition-colors duration-150 hover:text-ink" data-testid="nav-terms">
        Terms
      </Link>
    </nav>
  );
}

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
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
