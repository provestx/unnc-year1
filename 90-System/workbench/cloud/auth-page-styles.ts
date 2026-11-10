// Server-rendered auth pages use the workbench paper palette and control sizes.
// Keep these tokens aligned with app/paper-workbench.css; auth has no app CSS bundle.
export const authPageStyles = `
:root {
  --background: #f7f5ef;
  --foreground: #273138;
  --card: #fff;
  --primary: #30529c;
  --primary-foreground: #fff;
  --muted: #efeee8;
  --muted-foreground: #5b6975;
  --border: #e3e1d9;
  --input: #d8d8d2;
  --ring: #4166b0;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont,
    "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei",
    "Noto Sans CJK SC", "Noto Sans SC", Arial, sans-serif;
  color: var(--foreground);
  background: var(--background);
  font-size: 16px;
  line-height: 1.6;
}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100svh; }
.site-header {
  padding: 16px 24px;
  border-bottom: 1px solid var(--border);
  background: var(--card);
  font-size: 17px;
  font-weight: 650;
}
main {
  width: min(400px, calc(100% - 32px));
  margin: clamp(32px, 7vh, 64px) auto;
  padding: 24px;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 12px;
}
h1 { margin: 0 0 20px; font-size: 24px; font-weight: 650; line-height: 1.4; }
p { margin: 0 0 16px; color: var(--muted-foreground); font-size: 14px; }
.notice { padding: 10px 12px; background: var(--muted); border-radius: 8px; font-size: 13px; }
label { display: block; margin: 16px 0 6px; font-size: 14px; font-weight: 500; }
form > label:first-of-type { margin-top: 0; }
input, button { width: 100%; min-height: 44px; padding: 10px 12px; border-radius: 8px; font: inherit; }
input { min-width: 0; border: 1px solid var(--input); color: var(--foreground); background: var(--card); }
input:focus-visible, button:focus-visible, a:focus-visible { outline: 2px solid var(--ring); outline-offset: 3px; }
button { margin-top: 20px; border: 1px solid transparent; background: var(--primary); color: var(--primary-foreground); cursor: pointer; font-size: 14px; font-weight: 500; line-height: 1.5; }
button:not(:disabled):active, button[data-action-pressed="true"]:not(:disabled) { background-image: linear-gradient(color-mix(in srgb, currentColor 14%, transparent), color-mix(in srgb, currentColor 14%, transparent)); }
@media (prefers-reduced-motion: no-preference) {
  button:not(:disabled):active, button[data-action-pressed="true"]:not(:disabled) { scale: 0.985; }
}
button:disabled { cursor: default; opacity: .5; }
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
  form[aria-busy="true"] button[type="submit"]::after, button[data-action-pending]::after {
    border-right-color: currentColor;
    opacity: 0.7;
  }
}
@keyframes action-pending-turn { to { transform: rotate(360deg); } }
a { color: var(--primary); text-underline-offset: 3px; }
a, button, input { touch-action: manipulation; }
footer { margin-top: 12px; text-align: center; font-size: 14px; }
footer a { display: inline-flex; align-items: center; min-height: 44px; padding: 6px; }
.hint { margin: 6px 0 0; font-size: 12px; }
#formStatus { margin: 12px 0 0; overflow-wrap: anywhere; }
#formStatus:empty { display: none; }
@media (max-width: 480px) {
  .site-header { padding: 14px 16px; }
  main { margin-top: 24px; padding: 20px; }
}
`;
