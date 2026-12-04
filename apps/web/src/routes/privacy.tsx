import { LegalPage } from "@studio/public-pages";
import { createFileRoute } from "@tanstack/react-router";
import { copy } from "../lib/copy";

export const Route = createFileRoute("/privacy")({
  head: () => ({ meta: [{ title: "Privacy Policy · Everyfield Studio" }] }),
  component: () => <LegalPage markdown={copy.privacy} />,
});
