import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { forgetFollowTap, hasTappedFollow, rememberFollowTap } from "./followGate";

beforeEach(() => forgetFollowTap());
afterEach(() => vi.restoreAllMocks());

test("a fresh browser has not tapped Follow", () => {
  expect(hasTappedFollow()).toBe(false);
});

test("a tap is remembered in this browser under svai_followed", () => {
  rememberFollowTap();
  expect(hasTappedFollow()).toBe(true);
  expect(localStorage.getItem("svai_followed")).toBe("1");
});

test("a tap stored on an earlier visit still counts", () => {
  localStorage.setItem("svai_followed", "1");
  expect(hasTappedFollow()).toBe(true);
});

test("any other stored value does not count", () => {
  localStorage.setItem("svai_followed", "yes");
  expect(hasTappedFollow()).toBe(false);
});

test("storage that throws reads as not tapped, and a tap still unlocks the page", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("SecurityError");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  expect(hasTappedFollow()).toBe(false);
  expect(() => rememberFollowTap()).not.toThrow();
  expect(hasTappedFollow()).toBe(true);
});

test("forgetFollowTap clears both the page memory and storage", () => {
  rememberFollowTap();
  forgetFollowTap();
  expect(hasTappedFollow()).toBe(false);
  expect(localStorage.getItem("svai_followed")).toBeNull();
});

test("forgetFollowTap never throws when storage does", () => {
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
    throw new Error("SecurityError");
  });
  expect(() => forgetFollowTap()).not.toThrow();
});
