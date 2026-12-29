// Server-rendered auth pages follow DESIGN.md (Warm Academic Blue).
// Auth pages do not load the client CSS bundle.
export const authPageStyles = `
:root {
  --background: #faf8f1;
  --foreground: #152f47;
  --card: #fdfdfb;
  --primary: #183d5b;
  --primary-hover: #1b3c63;
  --primary-foreground: #fdfdfb;
  --accent: #183d5b;
  --secondary: #f3eee2;
  --secondary-foreground: #152f47;
  --muted: #f3eee2;
  --muted-foreground: #5b687c;
  --border: #d4d3c9;
  --input: #c8d1de;
  --ring: #183d5b;
  --serif: "Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", "Georgia", serif;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont,
    "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei",
    "Noto Sans CJK SC", "Noto Sans SC", Arial, sans-serif;
  color: var(--foreground);
  background: var(--background);
  font-size: 16px;
  line-height: 1.65;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100svh;
  background: var(--background);
  -webkit-font-smoothing: antialiased;
}
.site-header {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 15px clamp(20px, 4vw, 40px);
  border-bottom: 1px solid var(--border);
  background: var(--card);
  font-family: var(--serif);
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.01em;
}
.site-header a {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--foreground);
  text-decoration: none;
}
.site-header a::before {
  content: "S";
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--accent);
  color: var(--primary-foreground);
  font-family: var(--serif);
  font-size: 14px;
  font-weight: 700;
}
main {
  position: relative;
  overflow: hidden;
  width: min(440px, calc(100% - 32px));
  margin: clamp(36px, 8vh, 72px) auto;
  padding: 34px 30px 26px;
  background: var(--card);
  border: 1px solid var(--border);
  border-top: 3px double var(--primary);
  border-radius: 3px;
}
h1 { margin: 0 0 18px; font-family: var(--serif); font-size: 25px; font-weight: 700; letter-spacing: -0.015em; line-height: 1.3; color: var(--foreground); }
p { margin: 0 0 16px; color: var(--muted-foreground); font-size: 14px; line-height: 1.65; }
p[role="status"]:empty { display: none; }
p[role="alert"] {
  padding: 10px 12px;
  border: 1px solid #ecc6c2;
  border-radius: 8px;
  background: #fdf1f0;
  color: #b5342a;
}
.notice { padding: 10px 12px; background: var(--muted); border: 1px solid var(--border); border-radius: 8px; font-size: 13px; }
label { display: block; margin: 16px 0 6px; font-size: 13.5px; font-weight: 550; color: var(--foreground); }
label > input { margin-top: 6px; }
form > label:first-of-type { margin-top: 0; }
input, button { width: 100%; min-height: 44px; padding: 10px 12px; border-radius: 4px; font: inherit; }
input {
  min-width: 0;
  border: 1px solid var(--input);
  color: var(--foreground);
  background: var(--card);
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
input:hover { border-color: #b5a894; }
input:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 2.5px rgba(36, 82, 65, 0.14);
}
button:focus-visible, a:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; border-radius: 4px; }
button {
  margin-top: 18px;
  border: 1px solid var(--primary);
  background: var(--primary);
  color: var(--primary-foreground);
  cursor: pointer;
  font-size: 14.5px;
  font-weight: 600;
  line-height: 1.5;
  box-shadow: 0 2px 6px rgba(184, 80, 50, 0.2);
  transition: background-color 140ms ease, border-color 140ms ease;
}
button:hover:not(:disabled) { background: var(--primary-hover); border-color: var(--primary-hover); }
button[value="issue"] {
  margin-top: 12px;
  background: var(--secondary);
  color: var(--foreground);
  border-color: var(--input);
  box-shadow: none;
}
button[value="issue"]:hover:not(:disabled) {
  background: #ece3d4;
  border-color: #b5a894;
}
button:not(:disabled):active, button[data-action-pressed="true"]:not(:disabled) {
  background-image: linear-gradient(color-mix(in srgb, currentColor 10%, transparent), color-mix(in srgb, currentColor 10%, transparent));
}
@media (prefers-reduced-motion: no-preference) {
  button:not(:disabled):active, button[data-action-pressed="true"]:not(:disabled) { scale: 0.99; }
}
button:disabled { cursor: default; opacity: .55; }
form[aria-busy="true"] button[type="submit"], button[data-action-pending] { position: relative; padding-inline-end: 1.8em; }
form[aria-busy="true"] button[type="submit"]::after, button[data-action-pending]::after {
  content: "";
  position: absolute;
  top: 50%;
  inset-inline-end: 0.7em;
  width: 0.72em;
  height: 0.72em;
  pointer-events: none;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  translate: 0 -50%;
}
@media (prefers-reduced-motion: no-preference) {
  form[aria-busy="true"] button[type="submit"]::after, button[data-action-pending]::after {
    animation: action-pending-turn 0.8s linear infinite;
  }
}
@media (prefers-reduced-motion: reduce) {
  input, button { transition: none; }
  form[aria-busy="true"] button[type="submit"]::after, button[data-action-pending]::after {
    border-right-color: currentColor;
    opacity: 0.7;
  }
}
@keyframes action-pending-turn { to { transform: rotate(360deg); } }
a { color: var(--accent); text-underline-offset: 3px; }
a, button, input { touch-action: manipulation; }
footer {
  margin-top: 20px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
  display: flex;
  justify-content: center;
  gap: 18px;
  flex-wrap: wrap;
  text-align: center;
  font-size: 14px;
}
footer a { display: inline-flex; align-items: center; min-height: 44px; padding: 6px 8px; font-weight: 500; text-decoration: none; color: var(--muted-foreground); }
footer a:hover { color: var(--foreground); text-decoration: underline; }
.hint { margin: 6px 0 0; font-size: 12px; color: var(--muted-foreground); }
#formStatus { margin: 12px 0 0; overflow-wrap: anywhere; }
#formStatus:empty { display: none; }
.invite-share {
  margin-bottom: 22px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--border);
}
.invite-share textarea, .invite-form textarea {
  display: block;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid #788898;
  border-radius: 8px;
  background: var(--card);
  color: var(--foreground);
  font: 16px/1.5 ui-monospace, monospace;
  overflow-wrap: anywhere;
  word-break: break-all;
  resize: vertical;
}
.invite-share textarea[readonly] { background: #edf3fa; }
.invite-share textarea:focus, .invite-form textarea:focus {
  outline: 2px solid var(--ring);
  outline-offset: 2px;
}
.invite-share button, .invite-form button, .invite-form input, .invite-list button { border-radius: 8px; }
.invite-form input { font-size: 16px; border-color: #788898; }
.invite-copy { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.invite-copy button { flex: 1 0 max-content; width: auto; margin: 0; padding-inline: 8px; box-shadow: none; }
#copyToken, .invite-list button { background: var(--card); color: var(--primary); border-color: #788898; box-shadow: none; }
@media (hover: hover) and (pointer: fine) {
  #copyToken:hover, .invite-list button:hover { background: #edf3fa; border-color: var(--primary); }
}
.invite-share .hint, .invite-form .hint { font-size: 13px; margin-top: 10px; }
#inviteStatus { min-height: 3.3em; margin-bottom: 10px; }
#inviteStatus:is([data-state="inactive"],[data-state="incorrect"],[data-state="failed"],[data-state="unavailable"]) { color: #b83b32; }
#inviteStatus[data-state="accepted"] { color: #2d5c57; }
#inviteActions button[value="issue"] { margin-top: 0; font-variant-numeric: tabular-nums; }
#inviteActions button:disabled { opacity: 1; background: var(--muted); border-color: var(--border); color: var(--muted-foreground); }
#inviteActions label { margin-top: 18px; }
.invite-list { padding: 0; margin: 24px 0 0; list-style: none; }
.invite-list li { padding-top: 16px; border-top: 1px solid var(--border); overflow-wrap: anywhere; font-size: 14px; }
.invite-list li + li { margin-top: 16px; }
.invite-list button { margin-top: 10px; }
@media (max-width: 480px) {
  .site-header { padding: 14px 16px; }
  main { margin-top: 24px; padding: 22px 20px; }
}
`;
