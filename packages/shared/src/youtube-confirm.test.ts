import { describe, expect, test } from "bun:test";
import { needsPublicPostConfirm, publicPostConfirmLine } from "./api.ts";

describe("the first public post on a connection whose channel is unknown (#24)", () => {
  const unknown = { confirmPublicPost: true };
  test("Public and Unlisted ask; Private and scheduled posts don't; nor does a connection that posted or confirmed", () => {
    expect(needsPublicPostConfirm(unknown, { visibility: "public", publishAt: null })).toBe(true);
    expect(needsPublicPostConfirm(unknown, { visibility: "unlisted", publishAt: null })).toBe(true);
    expect(needsPublicPostConfirm(unknown, { visibility: "private", publishAt: null })).toBe(false);
    expect(needsPublicPostConfirm(unknown, { visibility: "public", publishAt: "2026-12-06T15:00:00Z" })).toBe(false);
    expect(needsPublicPostConfirm({ confirmPublicPost: false }, { visibility: "public", publishAt: null })).toBe(false);
  });
  test("the line, word for word", () => {
    expect(publicPostConfirmLine("media@vertical.example")).toBe("This will post publicly to the YouTube channel of media@vertical.example. Post now?");
  });
});
