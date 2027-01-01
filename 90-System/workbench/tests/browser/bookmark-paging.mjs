// Compile the real bookmark and paging controls with a deterministic history.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import fs from "node:fs";
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const mocks = {
  history: `export async function readSharedLearningHistory(){
    window.reads++;
    return [1,2,3].map(i=>({sessionId:String(i),state:'active',updatedAt:'2027-01-0'+(4-i),
    summary:{sourceAvailable:true,materialTitle:i===1?'长标题'.repeat(45):'短标题',materialVersionId:'v'+i,readOnly:false,answeredQuestions:1,totalQuestions:3,
    continuation:{position:'第'+i+'题',action:'resume',detail:'进度',actionLabel:'继续作答',label:'进行中'}}}));
  }`,
  client: `export const canUsePrivateLearning=()=>true,createLearningClient=()=>({}); export class LearningClientError extends Error{}`,
  state: `export {useMemoryRead,useRetainedOperation} from "./hooks/use-retained-state.tsx";
    export function useRetainedState(key,initial){return [initial,()=>{},()=>()=>true]}`,
};
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
 import {createRoot} from 'react-dom/client';
 import {ContinueLearning} from './app/account/ContinueLearning';
 window.reads=0;
 createRoot(document.getElementById('workbench-main')).render(<ContinueLearning principal={{kind:'account',accountId:'synthetic'}} csrfToken="test" onResume={id=>window.chosen=id}/>);
 `,
  },
  plugins: [
    {
      name: "history",
      setup(b) {
        b.onResolve({ filter: /^@\/hooks\/use-retained-state$/ }, () => ({
          path: "state",
          namespace: "fake",
        }));
        b.onResolve(
          { filter: /^@\/lib\/learning\/(shared-history|client)$/ },
          (a) => ({
            path: a.path.endsWith("client") ? "client" : "history",
            namespace: "fake",
          }),
        );
        b.onLoad({ filter: /.*/, namespace: "fake" }, (a) => ({
          contents: mocks[a.path],
          resolveDir: process.cwd(),
        }));
      },
    },
  ],
  bundle: true,
  jsx: "automatic",
  write: false,
  outfile: "fixture.js",
  define: { "process.env.NODE_ENV": '"production"' },
});
test("bookmark paging keeps the deck, position and correct session without another history read", async (t) => {
  const b = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  });
  t.after(() => b.close());
  const css = "dist/client/_next/static/css/";
  for (const width of [390, 1280]) {
    const p = await b.newPage({ viewport: { width, height: 800 } });
    p.setDefaultTimeout(5000);
    await p.setContent(
      '<div style="height:1150px"></div><main id="workbench-main"></main>',
    );
    await p.addStyleTag({
      content: fs
        .readdirSync(css)
        .filter((f) => f.endsWith(".css"))
        .map((f) => fs.readFileSync(css + f, "utf8"))
        .join("\n"),
    });
    await p.addScriptTag({
      content: outputFiles.find((x) => x.path.endsWith(".js")).text,
    });
    const deck = p.getByRole("region", { name: "切换书签" });
    await deck.waitFor();
    await deck.evaluate((el) => {
      el.scrollIntoView({ block: "center", behavior: "instant" });
      window.deck = el;
    });
    const y = (await deck.boundingBox()).y;
    await deck.getByLabel("下一张").click();
    await deck.getByText("2 / 3").waitFor();
    await p.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    assert.equal(await deck.evaluate((el) => el === window.deck), true);
    assert.ok(Math.abs((await deck.boundingBox()).y - y) <= 1);
    await deck.press("End");
    await deck.getByText("3 / 3").waitFor();
    await p.getByRole("button", { name: "继续作答" }).click();
    assert.deepEqual(await p.evaluate(() => [window.reads, window.chosen]), [
      1,
      "3",
    ]);
    await p.close();
  }
});
