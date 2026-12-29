import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { FirstUseGuide } from "../../../app/account/FirstUseGuide";
import {
  FirstPracticeProvider,
  useFirstPracticePublisher,
} from "../../../app/account/first-practice-state";
import { locationDefaults } from "../../../lib/workbench-state.mjs";
import type { WorkbenchLocation } from "../../../hooks/use-workbench-location";

const accounts = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
];
const sessionId = "33333333-3333-4333-8333-333333333333";
const materialId = "44444444-4444-4444-8444-444444444444";
function Fixture() {
  const [account, setAccount] = useState(accounts[0]);
  const [location, setLocation] = useState<WorkbenchLocation>({
    ...locationDefaults,
    view: "report" as const,
    rroute: sessionId,
  });
  const publish = useFirstPracticePublisher();
  useEffect(() => {
    Object.assign(window, {
      guideCompletion: {
        account,
        setAccount: (index: number) => setAccount(accounts[index]),
        setPage: (view: "today" | "courses" | "report") =>
          setLocation({ ...locationDefaults, view, rroute: sessionId }),
        nextUpload: () =>
          publish(account, "uploadTransfer", {
            localId: "local:55555555-5555-4555-8555-555555555555",
            courseId: "66666666-6666-4666-8666-666666666666",
            state: "uploading",
          }),
        report: (patch: object) =>
          publish(account, "report", {
            sessionId,
            materialId,
            ready: false,
            phase: "loading",
            latestGraded: false,
            ...patch,
          }),
      },
    });
  }, [account, publish]);
  return (
    <main>
      <h1>合成引导状态测试</h1>
      <FirstUseGuide
        key={account}
        accountId={account}
        csrfToken="synthetic-token"
        location={location}
        onCourses={() => {}}
        onProcessing={() => {}}
        onPractice={() => {}}
        onReport={() => {}}
      />
      <button>当前页面操作</button>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <FirstPracticeProvider>
    <Fixture />
  </FirstPracticeProvider>,
);
