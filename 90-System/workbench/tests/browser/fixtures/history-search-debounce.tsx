import { useState } from "react";
import { createRoot } from "react-dom/client";
import { HistoryView } from "../../../app/history-view";
import { locationDefaults } from "../../../lib/workbench-state.mjs";
function App() {
  const [location, setLocation] = useState({
    ...locationDefaults,
    view: "history",
    hpage: 1,
    htpage: 1,
    htab: "rounds",
  });
  return (
    <HistoryView
      data={
        {
          userRole: "admin",
          storageMode: "local",
          readAt: "synthetic",
          courses: [],
        } as never
      }
      location={location as never}
      navigate={(patch) => {
        setLocation((current) => ({ ...current, ...patch }));
        return true;
      }}
      onPractice={() => {}}
    />
  );
}
createRoot(document.getElementById("root")!).render(<App />);
