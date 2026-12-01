import { useRef, useState, type MouseEvent } from "react";
import { motion } from "motion/react";
import { sendEvent } from "../lib/analytics";
import type { MediaItem } from "../lib/api";
import { buildMediaFilename, downloadVariant } from "../lib/download";
import { hasTappedFollow } from "../lib/followGate";
import { cascade } from "../lib/motion";
import { enShared } from "../locales/en";
import type { FollowPopupStrings, PhotoStrings } from "../locales/types";
import { FollowPopup } from "./FollowPopup";

type TileState = "idle" | "saving" | "saved" | "failed";

const STAGGER_MS = 600;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function PhotoGrid({
  photos,
  audio,
  handle,
  id,
  platform,
  strings = enShared.photos,
  popupStrings = enShared.followPopup,
}: {
  photos: MediaItem[];
  audio: MediaItem | null;
  handle: string;
  id: string;
  platform: "twitter" | "tiktok" | "reddit" | "instagram" | "facebook";
  strings?: PhotoStrings;
  popupStrings?: FollowPopupStrings;
}) {
  const [states, setStates] = useState<TileState[]>(() => photos.map(() => "idle"));
  const [savingAll, setSavingAll] = useState(false);
  const [soundState, setSoundState] = useState<TileState>("idle");
  // The save waiting on a Follow tap, and the button to hand focus back to.
  const [pending, setPending] = useState<(() => void) | null>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const locked = !hasTappedFollow();

  // Photo and sound saves need the Follow tap too (owner decision, 2026-12-02).
  // Until this browser has tapped Follow, a save opens the follow popup and runs
  // from its Download button. After that, saves start at once with no popup, so
  // a slideshow does not become one popup per photo.
  function gate(save: () => void) {
    return (e: MouseEvent<HTMLButtonElement>) => {
      // The second click of a double-click is never a new save. After the
      // popup's Download closes it, that click lands on whatever button was
      // under the popup, and on an unlocked grid it would start a save.
      if (e.detail > 1) return;
      if (hasTappedFollow()) {
        save();
        return;
      }
      openerRef.current = e.currentTarget;
      setPending(() => save);
    };
  }

  // Every way out of the popup hands focus back to the button that opened it.
  function closePopup() {
    setPending(null);
    openerRef.current?.focus();
  }

  function downloadFromPopup() {
    const save = pending;
    closePopup();
    save?.();
  }

  function setTile(i: number, next: TileState) {
    setStates((prev) => prev.map((s, idx) => (idx === i ? next : s)));
  }

  // Save a single tile; returns whether it succeeded so Save all can carry on.
  async function savePhoto(i: number): Promise<void> {
    const variant = photos[i]?.variants[0];
    if (!variant) {
      setTile(i, "failed");
      return;
    }
    setTile(i, "saving");
    try {
      await downloadVariant(
        variant.url,
        buildMediaFilename(handle, id, "photo", photos[i].index),
        () => {},
      );
      setTile(i, "saved");
    } catch {
      setTile(i, "failed");
    }
  }

  async function onPhotoClick(i: number) {
    // Ignore tile taps while a Save all sweep is in flight so a photo isn't
    // downloaded (and beaconed) twice.
    if (savingAll || states[i] === "saving") return;
    sendEvent("download", { quality: "photo", platform });
    await savePhoto(i);
  }

  // One album beacon for the whole batch, then a staggered sequential save so we
  // don't fire a burst of downloads; a failed tile is marked and the rest go on.
  async function onSaveAll() {
    if (savingAll) return;
    setSavingAll(true);
    sendEvent("download", { quality: "album", platform });
    for (let i = 0; i < photos.length; i++) {
      await savePhoto(i);
      if (i < photos.length - 1) await sleep(STAGGER_MS);
    }
    setSavingAll(false);
  }

  async function onSound() {
    if (!audio || soundState === "saving") return;
    const variant = audio.variants[0];
    if (!variant) return;
    setSoundState("saving");
    sendEvent("download", { quality: "sound", platform });
    try {
      await downloadVariant(variant.url, buildMediaFilename(handle, id, "sound"), () => {});
      setSoundState("saved");
    } catch {
      setSoundState("failed");
    }
  }

  return (
    <section aria-label={strings.sectionLabel} className="space-y-3.5">
      <motion.div {...cascade(2)} className="flex flex-wrap gap-2.5">
        <button
          type="button"
          onClick={gate(() => void onSaveAll())}
          aria-haspopup={locked ? "dialog" : undefined}
          aria-busy={savingAll}
          className="quality-btn quality-btn-primary font-semibold"
        >
          {strings.saveAll}
        </button>
        {audio && (
          <button
            type="button"
            onClick={gate(() => void onSound())}
            aria-haspopup={locked ? "dialog" : undefined}
            aria-busy={soundState === "saving"}
            data-state={soundState}
            className="quality-btn font-semibold"
          >
            {soundState === "saved"
              ? strings.soundSaved
              : soundState === "failed"
                ? strings.soundRetry
                : strings.sound}
          </button>
        )}
      </motion.div>

      <motion.div {...cascade(3)} className="photo-grid">
        {photos.map((photo, i) => {
          const src = photo.thumbnail ?? photo.variants[0]?.url ?? null;
          return (
            <button
              key={photo.index}
              type="button"
              onClick={gate(() => void onPhotoClick(i))}
              aria-haspopup={locked ? "dialog" : undefined}
              data-state={states[i]}
              aria-label={strings.savePhotoN.replace("{n}", String(photo.index))}
              className="photo-tile group"
            >
              {src ? (
                <img src={src} alt="" loading="lazy" />
              ) : (
                <span aria-hidden className="photo-tile-empty" />
              )}
              <span aria-hidden className="photo-tile-overlay">
                {states[i] === "saved" ? (
                  <CheckIcon />
                ) : states[i] === "failed" ? (
                  <CrossIcon />
                ) : states[i] === "saving" ? (
                  <Spinner />
                ) : null}
              </span>
            </button>
          );
        })}
      </motion.div>
      {pending && (
        <FollowPopup strings={popupStrings} onDownload={downloadFromPopup} onClose={closePopup} />
      )}
    </section>
  );
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="check-draw size-6"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M4 12.5 10 18.5 20 6" />
    </svg>
  );
}

function CrossIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-6"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M6 6 18 18M18 6 6 18" />
    </svg>
  );
}

function Spinner() {
  return (
    <svg viewBox="0 0 24 24" className="photo-spinner size-6" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.3" strokeWidth="3" />
      <path
        d="M21 12a9 9 0 0 0-9-9"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}
