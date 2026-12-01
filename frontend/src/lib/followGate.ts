/**
 * Whether this browser has tapped Follow in the follow popup, which is what
 * unlocks its Download button. The tap is all the site can see: checking a real
 * follow would need every visitor to sign in with X, so the tap is the unlock.
 *
 * Kept in localStorage so a returning visitor is not stopped again, and in page
 * memory as well, so a browser that refuses storage (private mode can throw)
 * still stays unlocked until the page closes. Never sent anywhere.
 */
const KEY = "svai_followed";

let tappedThisPage = false;

export function hasTappedFollow(): boolean {
  if (tappedThisPage) return true;
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberFollowTap(): void {
  tappedThisPage = true;
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    // Storage refused: page memory alone keeps this page unlocked.
  }
}

/** Back to a browser that never tapped Follow (tests start from here). */
export function forgetFollowTap(): void {
  tappedThisPage = false;
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Storage refused: nothing was stored to forget.
  }
}
