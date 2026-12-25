import { redirect } from "@tanstack/react-router";
import { ACCOUNT, lastAccount } from "../data/session";

export const OPEN_HOME = {
  to: "/open/$target",
  params: { target: "home" },
  replace: true,
} as const;

/** The prerendered homepage is on screen before the app runs, so its first script looks for an
 * account on this device. With one, it opens the household and turns the rest of the page into
 * hidden text, which the browser neither shows nor runs: nothing after `<plaintext>` can close it.
 * The build saves the second page load, see `scripts/build.ts`. */
export const LEAVE_SIGNED_IN = `try{if(localStorage.getItem("${ACCOUNT}")){location.replace("/open/home");document.write("<plaintext hidden>")}}catch{}`;

/** The same for a link to the homepage from inside the app. Every page loads the routes, so this
 * lives apart from `Home`, which would bring the whole homepage along. */
export function leaveSignedIn() {
  if (!import.meta.env.SSR && lastAccount()) throw redirect(OPEN_HOME);
}
