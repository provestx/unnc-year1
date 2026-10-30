import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { FirstUseGuide } from "../../../app/account/FirstUseGuide";
import {
  FirstPracticeProvider,
  useFirstPracticePublisher,
} from "../../../app/account/first-practice-state";
import { locationDefaults } from "../../../lib/workbench-state.mjs";
const account = "11111111-1111-4111-8111-111111111111",
  course = "22222222-2222-4222-8222-222222222222",
  intake = "33333333-3333-4333-8333-333333333333";
type QueueState =
  | "queued"
  | "processing"
  | "failed"
  | "unknown"
  | "needs_review"
  | "cancelled"
  | "deleted"
  | "reclaimed";
declare global {
  interface Window {
    setQueueState: (value: QueueState) => void;
    setQueueFar: (value: boolean) => void;
    setQueueView: (value: "processing" | "courses") => void;
  }
}
function Fixture() {
  const [state, setState] = useState<QueueState>("processing");
  const [far, setFar] = useState(false);
  const [view, setView] = useState<"processing" | "courses">("processing");
  const publish = useFirstPracticePublisher();
  useEffect(() => {
    window.setQueueState = setState;
    window.setQueueFar = setFar;
    window.setQueueView = setView;
  }, []);
  useEffect(() => {
    publish(account, "library", {
      ready: true,
      error: false,
      courses: [{ courseId: course, code: "SYN", name: "合成课程" }],
      materials: [],
    });
    publish(account, "queue", {
      ready: true,
      error: false,
      items: [
        {
          intakeId: intake,
          courseId: course,
          state: state === "reclaimed" ? "failed" : state,
          errorCode: state === "reclaimed" ? "RECLAIMED" : undefined,
          filename: "合成资料.docx",
        },
      ],
    });
  }, [publish, state]);
  return (
    <main className="paper-workbench">
      <FirstUseGuide
        accountId={account}
        csrfToken="synthetic"
        location={{
          ...locationDefaults,
          view,
          intake: view === "processing" ? intake : "",
          course,
        }}
        onCourses={() => setView("courses")}
        onProcessing={() => {}}
        onPractice={() => {}}
        onReport={() => {}}
      />
      <div data-test-queue-spacer style={{ height: far ? "120vh" : 0 }} />
      <section className="processing-queue">
        <li data-guide-intake={intake}>
          <div className="processing-item-heading">
            <p>合成处理状态</p>
          </div>
          <div className="processing-item-actions">
            {["failed", "unknown", "needs_review"].includes(state) && (
              <button id="view-processing" data-guide-review-open={intake}>
                查看处理状态
              </button>
            )}
            <button id="cancel-processing">取消处理</button>
          </div>
        </li>
      </section>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <FirstPracticeProvider>
    <Fixture />
  </FirstPracticeProvider>,
);
