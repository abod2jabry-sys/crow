"use client";
import { memo } from "react";
import AIChatPanel from "./AIChatPanel";

function RightPanel({
  // AI props
  aiCommand, setAiCommand, aiProcessing, aiMessages, executeAICommand,
}) {
  return (
    <div className="right-panel">
      <div className="right-panel-tabs">
        <button className="right-panel-tab active">⚡ AI</button>
      </div>
      <div className="right-panel-content">
        <AIChatPanel
          aiCommand={aiCommand} setAiCommand={setAiCommand}
          aiProcessing={aiProcessing} aiMessages={aiMessages}
          executeAICommand={executeAICommand}
        />
      </div>
    </div>
  );
}

export default memo(RightPanel);
