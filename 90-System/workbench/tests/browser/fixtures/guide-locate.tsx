import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { FirstUseGuide } from "../../../app/account/FirstUseGuide";
import {
  FirstPracticeProvider,
  useFirstPracticePublisher,
} from "../../../app/account/first-practice-state";
import { locationDefaults } from "../../../lib/workbench-state.mjs";
import type { WorkbenchLocation } from "../../../hooks/use-workbench-location";
const account = "11111111-1111-4111-8111-111111111111";
const course = "22222222-2222-4222-8222-222222222222";
declare global {
  interface Window {
    guideLocate: {
      trace: object[];
      far: (value: boolean) => void;
      mode: (value: string) => void;
      advance: () => void;
      replace: () => void;
      shown: (value: boolean) => void;
      rerender: () => void;
      active: boolean[];
      finish: () => void;
    };
  }
}
const trace: object[] = [];
const activeChanges: boolean[] = [];
const nativeScroll = HTMLElement.prototype.scrollIntoView;
HTMLElement.prototype.scrollIntoView = function (options) {
  trace.push({
    kind: "scroll",
    id: this.id,
    options,
    at: performance.now(),
    y: scrollY,
  });
  nativeScroll.call(this, options);
};
const nativeFocus = HTMLElement.prototype.focus;
HTMLElement.prototype.focus = function (options) {
  trace.push({
    kind: "focus",
    id: this.id,
    options,
    at: performance.now(),
    y: scrollY,
  });
  nativeFocus.call(this, options);
};
function Fixture() {
  const [far, setFar] = useState(false);
  const [shown, setShown] = useState(true);
  const [mode, setMode] = useState("course");
  const [replacement, setReplacement] = useState(0);
  const [version, setVersion] = useState(0);
  const publish = useFirstPracticePublisher();
  const location = {
    ...locationDefaults,
    view:
      mode === "report" ? "report" : mode === "course" ? "today" : "courses",
    rroute: "33333333-3333-4333-8333-333333333333",
    course,
  } as WorkbenchLocation;
  useEffect(() => {
    publish(account, "library", {
      ready: true,
      error: false,
      courses:
        mode === "course"
          ? []
          : [{ courseId: course, code: "SYN", name: "合成课程" }],
      materials: [],
    });
  }, [publish, mode]);
  useEffect(() => {
    Object.assign(window, {
      guideLocate: {
        trace,
        far: setFar,
        mode: setMode,
        advance: () =>
          publish(account, "library", {
            ready: true,
            error: false,
            courses: [{ courseId: course, code: "SYN", name: "合成课程" }],
            materials: [],
          }),
        replace: () => setReplacement((n) => n + 1),
        shown: setShown,
        rerender: () => setVersion((n) => n + 1),
        active: activeChanges,
        finish: () => {
          publish(account, "report", {
            sessionId: "33333333-3333-4333-8333-333333333333",
            materialId: "44444444-4444-4444-8444-444444444444",
            ready: true,
            phase: "complete",
            latestGraded: true,
          });
          setMode("report");
        },
      },
    });
  }, [publish]);
  return (
    <main className="paper-workbench" data-version={version}>
      {shown && (
        <FirstUseGuide
          accountId={account}
          csrfToken="synthetic"
          location={location}
          onCourses={() => {}}
          onPractice={() => {}}
          onProcessing={() => {}}
          onReport={() => {}}
          onActiveChange={(active) => {
            activeChanges.push(active);
          }}
        />
      )}
      <div style={{ height: far ? "120vh" : 330 }} />
      {mode === "dialog" ? (
        <dialog
          open
          className="practice-upload-card"
          style={{
            position: "fixed",
            inset: "80px auto auto 18px",
            margin: 0,
            width: 300,
            maxHeight: 240,
            overflowY: "auto",
          }}
        >
          <h2>上传资料</h2>
          <div style={{ height: 300 }} />
          <input id="dialog-file" aria-label="上传文件" type="file" />
          <div style={{ height: 120 }} />
        </dialog>
      ) : mode === "course" ? (
        <button
          key={replacement}
          id={`target-${replacement}`}
          data-first-practice="open-course"
          onClick={() => trace.push({ kind: "target-click" })}
        >
          新建课程
        </button>
      ) : (
        <section
          data-first-practice="upload"
          id="large-region"
          style={{ minHeight: 600, border: "1px solid #ddd" }}
        >
          <h2>上传资料</h2>
          <button id="upload-control">选择文件</button>
        </section>
      )}
      <label>
        保留输入
        <textarea id="draft" />
      </label>
      <div style={{ height: "120vh" }} />
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <FirstPracticeProvider>
    <Fixture />
  </FirstPracticeProvider>,
);
