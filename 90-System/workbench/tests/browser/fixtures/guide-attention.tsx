import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { useGuideAttention } from "../../../hooks/use-guide-attention";
import "../../../app/account/first-use-guide.css";
import "../../../app/account/guide-attention.css";

type State = {
  step: number;
  stepKey: string;
  ready: boolean;
  deferred: boolean;
  active: boolean;
};
declare global {
  interface Window {
    guideFixture: {
      update: (patch: Partial<State>) => void;
      scrolls: ScrollIntoViewOptions[];
      focuses: number;
    };
  }
}

const scrolls: ScrollIntoViewOptions[] = [];
const nativeScroll = HTMLElement.prototype.scrollIntoView;
HTMLElement.prototype.scrollIntoView = function (options) {
  if (this.matches(".first-practice-guide"))
    scrolls.push(options as ScrollIntoViewOptions);
  nativeScroll.call(this, options);
};

function Fixture() {
  const [state, setState] = useState<State>({
    step: Number(sessionStorage.getItem("guide-step") || "1"),
    stepKey: sessionStorage.getItem("guide-key") || "course",
    ready: false,
    deferred: false,
    active: true,
  });
  const { regionRef, headingRef, cancelPendingAttention } = useGuideAttention({
    scopeKey: "synthetic-account",
    ...state,
  });
  useEffect(() => {
    window.guideFixture = {
      scrolls,
      focuses: window.guideFixture?.focuses || 0,
      update: (patch) => {
        setState((previous) => {
          const next = { ...previous, ...patch };
          sessionStorage.setItem("guide-step", String(next.step));
          sessionStorage.setItem("guide-key", next.stepKey);
          return next;
        });
      },
    };
  }, []);
  return (
    <main className="paper-workbench">
      <section
        ref={regionRef}
        className="first-use-guide first-practice-guide"
        data-step={state.stepKey}
      >
        <div className="first-practice-heading">一轮练习 · 合成状态</div>
        <h2
          ref={headingRef}
          tabIndex={-1}
          onFocus={() => window.guideFixture.focuses++}
        >
          下一步：{state.stepKey}
        </h2>
        <p>合成进度；不连接账号、上传或 AI 服务。</p>
        <div className="first-practice-actions">
          <button
            type="button"
            className="first-practice-primary"
            onClick={() => {
              cancelPendingAttention();
              document.getElementById("next-action")?.focus();
            }}
          >
            定位当前操作
          </button>
        </div>
      </section>
      <div style={{ height: "120vh" }} />
      <label>
        正在作答
        <textarea id="answer" />
      </label>
      <div contentEditable suppressContentEditableWarning id="editor">
        可编辑内容
      </div>
      <button id="outside" type="button">
        结束编辑
      </button>
      <button id="next-action" type="button">
        开始下一步
      </button>
      <dialog id="native-dialog">
        <input aria-label="对话框编辑" />
      </dialog>
      <div id="custom-dialog" role="dialog" hidden>
        <input aria-label="自定义层编辑" />
      </div>
      <div style={{ height: "40vh" }} />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Fixture />
  </StrictMode>,
);
