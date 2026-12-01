import { fireEvent } from "@testing-library/react";

/**
 * Tap the follow popup's Follow link the way a visitor does. jsdom cannot open
 * the new tab a real tap opens, so a capture-phase preventDefault on document
 * skips that navigation; it stops nothing else, so the React click handler
 * that unlocks Download still runs.
 */
export function tapFollow(link: HTMLElement): void {
  const skipNavigation = (e: Event) => e.preventDefault();
  document.addEventListener("click", skipNavigation, true);
  try {
    fireEvent.click(link);
  } finally {
    document.removeEventListener("click", skipNavigation, true);
  }
}
