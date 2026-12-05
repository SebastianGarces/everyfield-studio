/** The public page copy (packages/public-pages/copy), the same files the static site renders. */
import { agreementVersion } from "@studio/public-pages";
import privacy from "@studio/public-pages/copy/privacy.md?raw";
import terms from "@studio/public-pages/copy/terms.md?raw";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import { AGREEMENT_COOKIE, readCookie } from "./agreement";

export const copy = { privacy, terms };

export const AGREEMENT_VERSION = agreementVersion(copy);

/** The version this browser agreed to, if any: from the request on the server, from document.cookie in the browser. */
export const readAgreement = createIsomorphicFn()
  .server(() => getCookie(AGREEMENT_COOKIE))
  .client(() => readCookie(document.cookie, AGREEMENT_COOKIE));
