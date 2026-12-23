// What main checks a page's requests against, and what it says when it refuses one.

/** A chat's id as a page may send it: it ends up in addresses and file names, so nothing else. */
export const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/;

// A request the app won't take (from a window it doesn't know, or not in the form it expects).
// It can reach the screen, so it is a sentence a person can act on.
export const NOT_ALLOWED = "Chat couldn't do that: the request wasn't in a form it accepts. Reload the window and try again.";
