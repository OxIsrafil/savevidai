import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Variant } from "../lib/api";
import { forgetFollowTap } from "../lib/followGate";
import { tapFollow } from "../test/tapFollow";
import { QualityButton } from "./QualityButton";

// Every test starts in a browser that has never tapped Follow.
beforeEach(() => forgetFollowTap());

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const variant: Variant = {
  label: "720p",
  width: 1280,
  height: 720,
  url: "https://video.twimg.com/v.mp4",
  size_bytes: 3,
};

// The CDN streams the variant's 3 bytes straight to the browser; anything else
// (the beacon) 204s.
function stubCdnAndBeacon() {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    if (String(input) === variant.url) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "content-length": "3" } });
    }
    return new Response(null, { status: 204 });
  });
}

// Records the filename of each save. Stubbing the link click also skips jsdom's
// unimplemented navigation to blob: URLs.
function captureSavedNames(): string[] {
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    names.push(this.download);
  });
  return names;
}

// A save click opens the follow popup; Follow unlocks its Download button, and
// the download starts from there.
async function saveThroughPopup() {
  await userEvent.click(screen.getByRole("button", { name: /1280×720/ }));
  const dialog = screen.getByRole("dialog");
  tapFollow(within(dialog).getByRole("link"));
  await userEvent.click(within(dialog).getByRole("button", { name: "Download" }));
}

test("a save click opens the follow popup and starts no download", async () => {
  const fetchMock = stubCdnAndBeacon();
  vi.stubGlobal("fetch", fetchMock);
  render(<QualityButton variant={variant} filename="f.mp4" />);
  const save = screen.getByRole("button", { name: /1280×720/ });
  expect(save).toHaveAttribute("aria-haspopup", "dialog");
  await userEvent.click(save);
  expect(screen.getByRole("dialog", { name: "Follow me on X" })).toBeInTheDocument();
  // No download fetch and no download beacon: nothing has started yet.
  expect(fetchMock).not.toHaveBeenCalled();
  expect(save).toHaveAttribute("data-phase", "idle");
});

test("Download closes the popup and starts exactly one download of that variant", async () => {
  const fetchMock = stubCdnAndBeacon();
  vi.stubGlobal("fetch", fetchMock);
  const saved = captureSavedNames();
  render(<QualityButton variant={variant} filename="f.mp4" />);
  await saveThroughPopup();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await screen.findByText("Saved")).toBeInTheDocument();
  // One fetch, straight from the CDN (no proxy), saved under the clean filename.
  const downloads = fetchMock.mock.calls.filter(([url]) => String(url) !== "/api/event");
  expect(downloads.map(([url]) => String(url))).toEqual([variant.url]);
  expect(saved).toEqual(["f.mp4"]);
  const beacons = fetchMock.mock.calls.filter(([url]) => String(url) === "/api/event");
  expect(beacons).toHaveLength(1);
});

test("a CDN refusal falls back to the proxy and the save still completes", async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url === variant.url) throw new TypeError("Failed to fetch");
    if (url.startsWith("/api/proxy")) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "content-length": "3" } });
    }
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal("fetch", fetchMock);
  const saved = captureSavedNames();
  render(<QualityButton variant={variant} filename="f.mp4" />);
  await saveThroughPopup();
  expect(await screen.findByText("Saved")).toBeInTheDocument();
  const downloads = fetchMock.mock.calls.filter(([url]) => String(url) !== "/api/event");
  expect(downloads.map(([url]) => String(url))).toEqual([
    variant.url,
    `/api/proxy?url=${encodeURIComponent(variant.url)}&filename=f.mp4`,
  ]);
  expect(saved).toEqual(["f.mp4"]);
});

test("a browser that has not tapped Follow cannot start a download", async () => {
  const fetchMock = stubCdnAndBeacon();
  vi.stubGlobal("fetch", fetchMock);
  render(<QualityButton variant={variant} filename="f.mp4" />);
  const save = screen.getByRole("button", { name: /1280×720/ });
  await userEvent.click(save);
  const download = within(screen.getByRole("dialog")).getByRole("button", { name: "Download" });
  expect(download).toBeDisabled();
  await userEvent.click(download);
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(save).toHaveAttribute("data-phase", "idle");
});

test("focus goes Follow, then Download once tapped, then back to the save button", async () => {
  vi.stubGlobal("fetch", stubCdnAndBeacon());
  render(<QualityButton variant={variant} filename="f.mp4" />);
  const save = screen.getByRole("button", { name: /1280×720/ });
  await userEvent.click(save);
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByRole("link")).toHaveFocus();
  tapFollow(within(dialog).getByRole("link"));
  const download = within(dialog).getByRole("button", { name: "Download" });
  expect(download).toHaveFocus();
  await userEvent.click(download);
  expect(save).toHaveFocus();
});

test("after one Follow tap, the next save opens with Download ready", async () => {
  vi.stubGlobal("fetch", stubCdnAndBeacon());
  render(<QualityButton variant={variant} filename="f.mp4" />);
  await saveThroughPopup();
  expect(await screen.findByText("Saved")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /Saved/ }));
  const download = within(screen.getByRole("dialog")).getByRole("button", { name: "Download" });
  expect(download).toBeEnabled();
  expect(download).toHaveFocus();
});

test.each([
  ["Escape", async () => userEvent.keyboard("{Escape}")],
  ["the close button", async () => userEvent.click(screen.getByRole("button", { name: "Close" }))],
  ["a backdrop click", async () => userEvent.click(screen.getByTestId("follow-popup-backdrop"))],
])("%s closes the popup, downloads nothing and returns focus to the save button", async (_how, act) => {
  const fetchMock = stubCdnAndBeacon();
  vi.stubGlobal("fetch", fetchMock);
  render(<QualityButton variant={variant} filename="f.mp4" />);
  const save = screen.getByRole("button", { name: /1280×720/ });
  await userEvent.click(save);
  await act();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(save).toHaveAttribute("data-phase", "idle");
  expect(save).toHaveFocus();
});

test("a click while the download runs does not reopen the popup", async () => {
  let finish = () => {};
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    if (String(input) === variant.url) {
      const stream = new ReadableStream({
        start(controller) {
          finish = () => {
            controller.enqueue(new Uint8Array([1, 2, 3]));
            controller.close();
          };
        },
      });
      return new Response(stream, { status: 200, headers: { "content-length": "3" } });
    }
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<QualityButton variant={variant} filename="f.mp4" />);
  await saveThroughPopup();
  const save = screen.getByRole("button", { name: /downloading|%/ });
  expect(save).toHaveAttribute("data-phase", "downloading");
  await userEvent.click(save);
  expect(screen.queryByRole("dialog")).toBeNull();
  finish();
  expect(await screen.findByText("Saved")).toBeInTheDocument();
});

test("fires a download beacon with the quality label when the download starts", async () => {
  const fetchMock = stubCdnAndBeacon();
  vi.stubGlobal("fetch", fetchMock);
  render(<QualityButton variant={variant} filename="f.mp4" />);
  await saveThroughPopup();
  const beaconCall = fetchMock.mock.calls.find(([url]) => String(url) === "/api/event");
  expect(beaconCall).toBeTruthy();
  expect(JSON.parse(String(beaconCall?.[1]?.body))).toEqual({
    type: "download",
    quality: "720p",
    platform: "twitter",
  });
});

test("threads the platform into the download beacon", async () => {
  const fetchMock = stubCdnAndBeacon();
  vi.stubGlobal("fetch", fetchMock);
  render(<QualityButton variant={variant} filename="f.mp4" platform="tiktok" />);
  await saveThroughPopup();
  const beaconCall = fetchMock.mock.calls.find(([url]) => String(url) === "/api/event");
  expect(JSON.parse(String(beaconCall?.[1]?.body))).toEqual({
    type: "download",
    quality: "720p",
    platform: "tiktok",
  });
});

test("download beacon failure does not block or alter the download", async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    if (String(input) === variant.url) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "content-length": "3" } });
    }
    throw new Error("blocked by ad-blocker");
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<QualityButton variant={variant} filename="f.mp4" />);
  await saveThroughPopup();
  expect(await screen.findByText("Saved")).toBeInTheDocument();
});

test("hd label without dimensions shows uppercase HD text and no redundant chip", () => {
  render(
    <QualityButton
      variant={{ label: "hd", width: null, height: null, url: "https://v16m.tiktokcdn-us.com/x.mp4", size_bytes: 1000 }}
      filename="user_1_hd.mp4"
      platform="tiktok"
    />,
  );
  // The pill text is the uppercased label, and there is no separate HD chip,
  // so "HD" appears exactly once (no doubled-up "HD HD").
  expect(screen.getAllByText("HD")).toHaveLength(1);
  // Lowercase "hd" is display-only uppercased; it must not appear.
  expect(screen.queryByText("hd")).not.toBeInTheDocument();
});

test("dimensioned hd variant shows the WxH text plus the HD chip", () => {
  render(
    <QualityButton
      variant={{ label: "1080p", width: 1920, height: 1080, url: "https://video.twimg.com/x.mp4", size_bytes: 1000 }}
      filename="v.mp4"
    />,
  );
  // Real dimensions render as text and still carry the small HD chip.
  expect(screen.getByText("1920×1080")).toBeInTheDocument();
  expect(screen.getByText("HD")).toBeInTheDocument();
});
