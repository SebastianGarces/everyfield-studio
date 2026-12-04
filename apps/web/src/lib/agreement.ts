/**
 * The privacy policy and terms agreement. Studio has no sign-in yet, so agreeing is remembered per browser in a
 * first-party cookie holding the version agreed to (a fingerprint of both texts). A changed text asks again.
 */

export const AGREEMENT_COOKIE = "studio_agreed";
/** About five years: the cookie only records a choice; a changed text resets it anyway. */
const MAX_AGE_S = 5 * 365 * 24 * 60 * 60;

/** Pages anyone can open without agreeing first: the agreement itself and the two texts it links to. */
export const PUBLIC_PATHS = ["/agree", "/privacy", "/terms"] as const;

export function isPublicPath(pathname: string): boolean {
  const p = pathname.replace(/\/+$/, "") || "/";
  return (PUBLIC_PATHS as readonly string[]).includes(p);
}

/** True when this page must wait for the agreement: an editor page, and no agreement to the current texts. */
export function needsAgreement(pathname: string, agreed: string | undefined, version: string): boolean {
  return !isPublicPath(pathname) && agreed !== version;
}

/** A same-site path to go on to after agreeing; anything else goes to the library. */
export function safeNext(next: unknown): string {
  return typeof next === "string" && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/agree") ? next : "/";
}

export function readCookie(cookieHeader: string, name: string): string | undefined {
  for (const part of cookieHeader.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export function agreementCookie(version: string): string {
  return `${AGREEMENT_COOKIE}=${encodeURIComponent(version)}; Path=/; Max-Age=${MAX_AGE_S}; SameSite=Lax`;
}
