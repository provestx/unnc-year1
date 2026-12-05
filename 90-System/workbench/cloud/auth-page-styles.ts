// Server-rendered auth pages follow DESIGN.md (Nottingham Architectural Editorial).
// Auth pages do not load the client CSS bundle.
export const authPageStyles = `
:root {
  --background: #f5f5f2;
  --foreground: #111315;
  --card: #ffffff;
  --primary: #111315;
  --primary-hover: #26292d;
  --primary-foreground: #ffffff;
  --accent: #0f4c3a;
  --secondary: #f3f3ef;
  --secondary-foreground: #111315;
  --muted: #f3f3ef;
  --muted-foreground: #525860;
  --border: #e4e4de;
  --input: #d4d4cc;
  --ring: #0f4c3a;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont,
    "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei",
    "Noto Sans CJK SC", "Noto Sans SC", Arial, sans-serif;
  color: var(--foreground);
  background: var(--background);
  font-size: 16px;
  line-height: 1.6;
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
  padding: 14px clamp(20px, 4vw, 40px);
  border-bottom: 1px solid var(--border);
  background: var(--card);
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.02em;
}
.site-header a {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--foreground);
  text-decoration: none;
}
.site-header a::before {
  content: "U";
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 5px;
  background: var(--foreground);
  color: var(--primary-foreground);
  font-size: 13px;
  font-weight: 700;
}
main {
  position: relative;
  overflow: hidden;
  width: min(440px, calc(100% - 32px));
  margin: clamp(36px, 8vh, 72px) auto;
  padding: 32px 28px 26px;
  background: var(--card);
  border: 1px solid var(--input);
  border-radius: 8px;
  box-shadow: 0 1px 2px rgba(17, 19, 21, 0.04);
}
h1 { margin: 0 0 18px; font-size: 22px; font-weight: 700; letter-spacing: -0.025em; line-height: 1.3; color: var(--foreground); }
p { margin: 0 0 16px; color: var(--muted-foreground); font-size: 14px; line-height: 1.65; }
p[role="status"]:empty { display: none; }
p[role="alert"] {
  padding: 10px 12px;
  border: 1px solid #f0c9c8;
  border-radius: 6px;
  background: #fdf2f2;
  color: #b92b27;
}
.notice { padding: 10px 12px; background: var(--muted); border: 1px solid var(--border); border-radius: 6px; font-size: 13px; }
label { display: block; margin: 16px 0 6px; font-size: 13.5px; font-weight: 550; color: var(--foreground); }
label > input { margin-top: 6px; }
form > label:first-of-type { margin-top: 0; }
input, button { width: 100%; min-height: 44px; padding: 10px 12px; border-radius: 6px; font: inherit; }
input {
  min-width: 0;
  border: 1px solid var(--input);
  color: var(--foreground);
  background: var(--card);
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
input:hover { border-color: #9fa3aa; }
input:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 2px rgba(15, 76, 58, 0.14);
}
button:focus-visible, a:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; border-radius: 4px; }
button {
  margin-top: 18px;
  border: 1px solid var(--primary);
  background: var(--primary);
  color: var(--primary-foreground);
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.5;
  transition: background-color 140ms ease, border-color 140ms ease;
}
button:hover:not(:disabled) { background: var(--primary-hover); border-color: var(--primary-hover); }
button[value="issue"] {
  margin-top: 12px;
  background: var(--secondary);
  color: var(--foreground);
  border-color: var(--input);
}
button[value="issue"]:hover:not(:disabled) {
  background: #eaeae4;
  border-color: #b8b8ae;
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
@media (max-width: 480px) {
  .site-header { padding: 14px 16px; }
  main { margin-top: 24px; padding: 22px 20px; }
}
`;
