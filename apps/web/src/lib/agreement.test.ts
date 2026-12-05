import { expect, test } from "bun:test";
import { agreementCookie, needsAgreement, readCookie, safeNext } from "./agreement";

test("AC:PUB-3 Privacy, Terms and the agreement open without agreeing; every editor page waits for it", () => {
  for (const path of ["/privacy", "/terms", "/agree", "/privacy/"]) expect(needsAgreement(path, undefined, "v2")).toBe(false);
  for (const path of ["/", "/upload", "/settings/connections", "/sermons/abc"]) {
    expect(needsAgreement(path, undefined, "v2")).toBe(true);
    // Agreed to an older text: asked again.
    expect(needsAgreement(path, "v1", "v2")).toBe(true);
    expect(needsAgreement(path, "v2", "v2")).toBe(false);
  }
});

test("the agreement cookie round-trips", () => {
  const set = agreementCookie("abc 1");
  expect(set).toContain("Path=/");
  expect(readCookie(`a=1; ${set.split(";")[0]}; b=2`, "studio_agreed")).toBe("abc 1");
});

test("after agreeing, only a same-site page is a place to go next", () => {
  expect(safeNext("/sermons/1?tab=clips")).toBe("/sermons/1?tab=clips");
  for (const bad of ["//evil.test", "https://evil.test", "/agree?next=/", undefined, 3]) expect(safeNext(bad)).toBe("/");
});
