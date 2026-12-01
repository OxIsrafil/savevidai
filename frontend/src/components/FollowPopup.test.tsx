import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { forgetFollowTap, rememberFollowTap } from "../lib/followGate";
import { enShared } from "../locales/en";
import { esShared } from "../locales/es";
import { hiShared } from "../locales/hi";
import { tapFollow } from "../test/tapFollow";
import { FollowPopup } from "./FollowPopup";

// Every test starts in a browser that has never tapped Follow.
beforeEach(() => forgetFollowTap());
afterEach(() => vi.restoreAllMocks());

// Copy, handle and URL are pinned as literals rather than read back from the
// tables or lib/social.ts, so a drifted string fails here.
const LOCALES = [
  {
    locale: "en",
    strings: enShared.followPopup,
    title: "Follow me on X",
    line: "New tools and updates, posted here first.",
    follow: "Follow @israfilv2",
    newTab: "(opens in a new tab)",
    download: "Download",
    locked: "Follow first, then your download unlocks.",
    close: "Close",
  },
  {
    locale: "es",
    strings: esShared.followPopup,
    title: "Sígueme en X",
    line: "Herramientas nuevas y novedades, primero aquí.",
    follow: "Seguir a @israfilv2",
    newTab: "(se abre en una pestaña nueva)",
    download: "Descargar",
    locked: "Sígueme primero y la descarga se desbloquea.",
    close: "Cerrar",
  },
  {
    locale: "hi",
    strings: hiShared.followPopup,
    title: "X पर मुझे फ़ॉलो करें",
    line: "नए टूल और अपडेट, सबसे पहले यहाँ।",
    follow: "@israfilv2 को फ़ॉलो करें",
    newTab: "(नए टैब में खुलता है)",
    download: "डाउनलोड करें",
    locked: "पहले फ़ॉलो करें, फिर डाउनलोड अनलॉक हो जाएगा।",
    close: "बंद करें",
  },
];

function renderPopup(strings = enShared.followPopup) {
  const onDownload = vi.fn();
  const onClose = vi.fn();
  const utils = render(<FollowPopup strings={strings} onDownload={onDownload} onClose={onClose} />);
  const dialog = screen.getByRole("dialog");
  return {
    ...utils,
    onDownload,
    onClose,
    dialog,
    follow: () => within(dialog).getByRole("link"),
    download: () => within(dialog).getByRole("button", { name: strings.download }),
  };
}

test.each(LOCALES)("$locale popup renders its copy, named by its title", (c) => {
  const { dialog } = renderPopup(c.strings);
  expect(screen.getByRole("dialog", { name: c.title })).toBe(dialog);
  expect(dialog).toHaveAttribute("aria-modal", "true");
  expect(within(dialog).getByText("@israfilv2")).toBeInTheDocument();
  expect(within(dialog).getByText(c.line)).toBeInTheDocument();
  expect(within(dialog).getByRole("link", { name: `${c.follow} ${c.newTab}` })).toBeInTheDocument();
  expect(within(dialog).getByText(c.newTab)).toHaveClass("sr-only");
  expect(within(dialog).getByRole("button", { name: c.download })).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: c.close })).toBeInTheDocument();
});

test.each(LOCALES)("$locale Download is locked until Follow is tapped, and says why", (c) => {
  const { dialog, download, follow } = renderPopup(c.strings);
  expect(download()).toBeDisabled();
  expect(download()).toHaveAccessibleDescription(c.locked);
  tapFollow(follow());
  expect(download()).toBeEnabled();
  expect(within(dialog).queryByText(c.locked)).toBeNull();
});

test("a locked Download does nothing", async () => {
  const { download, onDownload, onClose } = renderPopup();
  await userEvent.click(download());
  expect(onDownload).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

test("tapping Follow unlocks Download, moves focus to it, and remembers the tap", async () => {
  const { download, follow, onDownload } = renderPopup();
  tapFollow(follow());
  expect(download()).toHaveFocus();
  expect(localStorage.getItem("svai_followed")).toBe("1");
  await userEvent.click(download());
  expect(onDownload).toHaveBeenCalledTimes(1);
});

test("a middle-click on Follow unlocks too; a right-click does not", () => {
  const { download, follow } = renderPopup();
  fireEvent(follow(), new MouseEvent("auxclick", { bubbles: true, button: 2 }));
  expect(download()).toBeDisabled();
  fireEvent(follow(), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
  expect(download()).toBeEnabled();
});

test("once this browser has tapped Follow, the next popup opens unlocked", () => {
  const first = renderPopup();
  tapFollow(first.follow());
  first.unmount();
  const { download } = renderPopup();
  expect(download()).toBeEnabled();
  expect(download()).toHaveFocus();
});

test("a browser that refuses storage stays unlocked for the rest of the page", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("SecurityError");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("SecurityError");
  });
  const first = renderPopup();
  expect(first.download()).toBeDisabled();
  tapFollow(first.follow());
  expect(first.download()).toBeEnabled();
  first.unmount();
  expect(renderPopup().download()).toBeEnabled();
});

test("the Follow link opens the X profile in a new tab", () => {
  const { follow } = renderPopup();
  expect(follow()).toHaveAttribute("href", "https://x.com/israfilv2");
  expect(follow()).toHaveAttribute("target", "_blank");
  expect(follow()).toHaveAttribute("rel", "noopener noreferrer");
});

test("the X logo is inline and decorative: no image request, nothing read aloud", () => {
  const { dialog } = renderPopup();
  expect(dialog.querySelector("img")).toBeNull();
  const logo = dialog.querySelector("svg[fill='currentColor']");
  expect(logo).not.toBeNull();
  expect(logo?.closest("[aria-hidden='true']")).not.toBeNull();
});

test("renders in a portal on document.body, outside the tree that opened it", () => {
  const { container, dialog } = renderPopup();
  expect(container).not.toContainElement(dialog);
  expect(document.body).toContainElement(dialog);
});

test("focus lands on Follow when the popup opens locked", () => {
  const { follow } = renderPopup();
  expect(follow()).toHaveFocus();
});

test("focus lands on Download when the popup opens unlocked", () => {
  rememberFollowTap();
  const { download } = renderPopup();
  expect(download()).toHaveFocus();
});

test.each([
  ["locked", false, 2],
  ["unlocked", true, 3],
])("Tab and Shift+Tab cycle inside the %s dialog", async (_state, unlocked, stops) => {
  if (unlocked) rememberFollowTap();
  const { dialog } = renderPopup();
  const inside = () => expect(dialog).toContainElement(document.activeElement as HTMLElement);
  const seen = new Set<Element | null>();
  for (let i = 0; i < 4; i++) {
    await userEvent.tab();
    inside();
    seen.add(document.activeElement);
  }
  // Link and Close always, Download only once it is unlocked; focus never leaves.
  expect(seen.size).toBe(stops);
  for (let i = 0; i < 4; i++) {
    await userEvent.tab({ shift: true });
    inside();
  }
});

test("Download calls onDownload only; the close paths call onClose only", async () => {
  rememberFollowTap();
  const { download, onDownload, onClose } = renderPopup();
  await userEvent.click(download());
  expect(onDownload).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
});

test.each([
  ["Escape", async () => userEvent.keyboard("{Escape}")],
  ["the close button", async () => userEvent.click(screen.getByRole("button", { name: "Close" }))],
  ["a backdrop click", async () => userEvent.click(screen.getByTestId("follow-popup-backdrop"))],
])("%s closes without downloading", async (_how, act) => {
  const { onDownload, onClose } = renderPopup();
  await act();
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onDownload).not.toHaveBeenCalled();
});

test("the second click of a double-click on a save button does not dismiss the popup", () => {
  // The first click opens the popup, so the second lands on the new backdrop.
  const { onClose } = renderPopup();
  fireEvent.click(screen.getByTestId("follow-popup-backdrop"), { detail: 2 });
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBeInTheDocument();
});

test("fades and scales in when motion is allowed", () => {
  const { dialog } = renderPopup();
  expect(dialog.style.opacity).toBe("0");
  expect(dialog.style.transform).toContain("scale(0.96)");
});

test("a click inside the card does not close it", async () => {
  const { dialog, onClose } = renderPopup();
  await userEvent.click(within(dialog).getByText("@israfilv2"));
  expect(onClose).not.toHaveBeenCalled();
});

test("locks page scroll while open and restores it on close", () => {
  document.body.style.overflow = "";
  const { unmount } = renderPopup();
  expect(document.body.style.overflow).toBe("hidden");
  unmount();
  expect(document.body.style.overflow).toBe("");
});
