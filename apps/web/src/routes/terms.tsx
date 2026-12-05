import { LegalPage } from "@studio/public-pages";
import { createFileRoute } from "@tanstack/react-router";
import { copy } from "../lib/copy";

export const Route = createFileRoute("/terms")({
  head: () => ({ meta: [{ title: "Terms of Service · Everyfield Studio" }] }),
  component: () => <LegalPage markdown={copy.terms} />,
});
