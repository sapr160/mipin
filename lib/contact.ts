/**
 * The project's one public contact address. It is the appeal route on the
 * Suspension wall (issue #61) — the single thing a banned athlete can still do —
 * and the same address the Terms and the Privacy policy give for everything else,
 * because there is one operator and one inbox.
 *
 * Here rather than in `messages/`: it is the same string in both languages, and a
 * value that must be changed in exactly one place before launch is not copy. The
 * legal pages are MDX prose and still spell it out inline; the TODO beside each one
 * points here.
 */
export const CONTACT_EMAIL = "hola@mipin.app";
