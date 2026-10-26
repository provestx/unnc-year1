import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const output = "outputs/targeted/chromium.json";
fs.rmSync(output, { force: true });
const executable = chromium.executablePath();
if (!fs.statSync(executable).isFile() || /headless[_-]shell/.test(executable))
  throw Error("Complete Chromium is required");
const browser = await chromium.launch({
  executablePath: executable,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
let version;
try {
  const page = await browser.newPage();
  await page.setContent("<!doctype html><title>UNNC runtime probe</title>");
  if ((await page.title()) !== "UNNC runtime probe")
    throw Error("Chromium renderer did not respond");
  version = browser.version();
} finally {
  await browser.close();
}
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify({ executable, version }) + "\n");
console.log("CHROMIUM_RUNTIME_VERIFIED " + JSON.stringify({ version }));
