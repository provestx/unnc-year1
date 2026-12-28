// The single list of accounts that reset links and admin resets must never
// touch. The admin page and the local CLI import it; SQL is built from it.
export const PROTECTED_RESET_USERNAMES = Object.freeze([
  "provest",
  "destiny",
  "destinyrr",
  "admin",
  "preview",
  "personal",
  "root",
  "system",
]);
