// Server-rendered auth pages follow DESIGN.md (Academic Slate + Nottingham Cobalt).
// Auth pages do not load the client CSS bundle.
export const authPageStyles = `
:root {
  --background: #f8fafc;
  --foreground: #0f172a;
  --card: #ffffff;
  --primary: #1e3a8a;
  --primary-hover: #172554;
  --primary-foreground: #ffffff;
  --secondary: #f1f5f9;
  --secondary-foreground: #0f172a;
  --muted: #f1f5f9;
  --muted-foreground: #475569;
  --border: #e2e8f0;
  --input: #cbd5e1;
  --ring: #3b82f6;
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
  background:
    radial-gradient(ellipse 75% 48% at 15% -6%, rgba(56, 189, 248, 0.17), transparent 62%),
    radial-gradient(ellipse 68% 46% at 88% 4%, rgba(99, 102, 241, 0.15), transparent 64%),
    radial-gradient(ellipse 55% 42% at 75% 96%, rgba(20, 184, 166, 0.1), transparent 66%),
    linear-gradient(180deg, #f4f7fd 0%, #f7f9fe 50%, #f1f5fb 100%);
  -webkit-font-smoothing: antialiased;
}
.site-header {
  display: flex;
  align-items: center;
  gap: 10px;
  width: min(1160px, calc(100% - 32px));
  margin: 14px auto 0;
  padding: 12px 20px;
  border-radius: 18px;
  border: 1px solid rgba(148, 163, 184, 0.22);
  background: rgba(255, 255, 255, 0.74);
  backdrop-filter: blur(22px) saturate(175%);
  -webkit-backdrop-filter: blur(22px) saturate(175%);
  box-shadow:
    0 12px 30px -16px rgba(15, 23, 42, 0.12),
    inset 0 1px 0 rgba(255, 255, 255, 0.92);
  font-size: 17px;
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
  width: 30px;
  height: 30px;
  border-radius: 10px;
  background: linear-gradient(135deg, #1e3a8a 0%, #2563eb 100%);
  color: var(--primary-foreground);
  font-size: 13px;
  font-weight: 700;
  box-shadow:
    0 6px 16px -4px rgba(30, 58, 138, 0.4),
    inset 0 1px 0 rgba(255, 255, 255, 0.35);
}
main {
  position: relative;
  overflow: hidden;
  width: min(440px, calc(100% - 32px));
  margin: clamp(32px, 7vh, 68px) auto;
  padding: 32px 28px 26px;
  background: rgba(255, 255, 255, 0.78);
  backdrop-filter: blur(24px) saturate(180%);
  -webkit-backdrop-filter: blur(24px) saturate(180%);
  border: 1px solid rgba(148, 163, 184, 0.24);
  border-radius: 22px;
  box-shadow:
    0 22px 54px -18px rgba(15, 23, 42, 0.16),
    0 4px 14px -4px rgba(15, 23, 42, 0.05),
    inset 0 1px 0 rgba(255, 255, 255, 0.94);
}
main::before {
  content: "";
  position: absolute;
  inset: 0 0 auto 0;
  height: 3px;
  background: linear-gradient(90deg, #1e3a8a 0%, #3b82f6 55%, #06b6d4 100%);
}
h1 { margin: 0 0 18px; font-size: 24px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.3; color: var(--foreground); }
p { margin: 0 0 16px; color: var(--muted-foreground); font-size: 14px; line-height: 1.65; }
p[role="status"]:empty { display: none; }
p[role="alert"] {
  padding: 10px 12px;
  border: 1px solid #fecdd3;
  border-radius: 8px;
  background: #fff1f2;
  color: #be123c;
}
.notice { padding: 10px 12px; background: var(--muted); border-radius: 8px; font-size: 13px; }
label { display: block; margin: 16px 0 6px; font-size: 14px; font-weight: 550; color: var(--foreground); }
label > input { margin-top: 6px; }
form > label:first-of-type { margin-top: 0; }
input, button { width: 100%; min-height: 44px; padding: 10px 12px; border-radius: 8px; font: inherit; }
input {
  min-width: 0;
  border: 1px solid var(--input);
  color: var(--foreground);
  background: var(--card);
  transition: border-color 150ms ease, box-shadow 150ms ease;
}
input:hover { border-color: #94a3b8; }
input:focus-visible {
  outline: none;
  border-color: var(--primary);
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.18);
}
button:focus-visible, a:focus-visible { outline: 2px solid var(--ring); outline-offset: 3px; border-radius: 6px; }
button {
  margin-top: 18px;
  border: 1px solid transparent;
  background: var(--primary);
  color: var(--primary-foreground);
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.5;
  transition: background-color 160ms ease, border-color 160ms ease, transform 140ms ease;
}
button:hover:not(:disabled) { background: var(--primary-hover); }
button[value="issue"] {
  margin-top: 12px;
  background: var(--secondary);
  color: var(--primary);
  border-color: var(--border);
}
button[value="issue"]:hover:not(:disabled) {
  background: #eff6ff;
  border-color: #bfdbfe;
}
button:not(:disabled):active, button[data-action-pressed="true"]:not(:disabled) {
  background-image: linear-gradient(color-mix(in srgb, currentColor 12%, transparent), color-mix(in srgb, currentColor 12%, transparent));
}
@media (prefers-reduced-motion: no-preference) {
  button:not(:disabled):active, button[data-action-pressed="true"]:not(:disabled) { scale: 0.985; }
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
a { color: var(--primary); text-underline-offset: 3px; }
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
footer a { display: inline-flex; align-items: center; min-height: 44px; padding: 6px 8px; font-weight: 500; text-decoration: none; }
footer a:hover { text-decoration: underline; }
.hint { margin: 6px 0 0; font-size: 12px; color: var(--muted-foreground); }
#formStatus { margin: 12px 0 0; overflow-wrap: anywhere; }
#formStatus:empty { display: none; }
@media (max-width: 480px) {
  .site-header { padding: 14px 16px; }
  main { margin-top: 24px; padding: 22px 20px; }
}
`;
