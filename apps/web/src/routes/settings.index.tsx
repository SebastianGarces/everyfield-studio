import { createFileRoute, redirect } from "@tanstack/react-router";

/** Settings has one page for now: Connections. */
export const Route = createFileRoute("/settings/")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/connections" });
  },
});
