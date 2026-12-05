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
    radial-gradient(ellipse 80% 40% at 50% -12%, rgba(37, 99, 235, 0.08), transparent 65%),
    var(--background);
  -webkit-font-smoothing: antialiased;
}
.site-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 15px 24px;
  border-bottom: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(12px);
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
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--primary);
  color: var(--primary-foreground);
  font-size: 13px;
  font-weight: 700;
  box-shadow: 0 2px 6px rgba(30, 58, 138, 0.22);
}
main {
  width: min(420px, calc(100% - 32px));
  margin: clamp(32px, 7vh, 68px) auto;
  padding: 28px;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 16px;
  box-shadow: 0 12px 32px -8px rgba(15, 23, 42, 0.08), 0 2px 6px rgba(15, 23, 42, 0.03);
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
