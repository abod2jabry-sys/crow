"use client";
import { memo } from "react";

function AICommandBar({ aiCommand, setAiCommand, aiProcessing, aiMessages, executeAICommand }) {
  return (
    <div style={{ marginTop: "12px", borderRadius: "10px", border: "1px solid var(--border)", background: "rgba(0,0,0,0.3)", overflow: "hidden" }}>
      {aiMessages.length > 0 && (
        <div style={{ maxHeight: "120px", overflowY: "auto", padding: "8px 12px", borderBottom: "1px solid var(--border)" }}>
          {aiMessages.slice(-6).map((msg, i) => (
            <div key={i} style={{ marginBottom: "4px", fontSize: "12px", direction: "rtl" }}>
              <span style={{ color: msg.role === "user" ? "var(--accent)" : "#64b5f6", fontWeight: msg.role === "user" ? 700 : 400 }}>
                {msg.role === "user" ? "👤 " : "🤖 "}{msg.text}
              </span>
            </div>
          ))}
        </div>
      )}
      <div style={{ display: "flex", gap: "0", alignItems: "center" }}>
        <input
          value={aiCommand}
          onChange={(e) => setAiCommand(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); executeAICommand(aiCommand); } }}
          placeholder='⚡ اكتب أمر... مثال: "احذف أول 3 ثواني" أو "أضف موشن عند 15"'
          disabled={aiProcessing}
          style={{ flex: 1, padding: "10px 14px", fontSize: "13px", background: "transparent", border: "none", outline: "none", color: "#fff", direction: "rtl" }}
        />
        <button
          onClick={() => executeAICommand(aiCommand)}
          disabled={aiProcessing || !aiCommand.trim()}
          style={{ padding: "10px 16px", background: aiProcessing ? "rgba(201,160,78,0.2)" : "var(--accent)", color: aiProcessing ? "var(--accent)" : "#000", border: "none", fontWeight: 700, fontSize: "12px", cursor: aiProcessing ? "wait" : "pointer", whiteSpace: "nowrap" }}
        >
          {aiProcessing ? "⏳ جاري..." : "⚡ نفّذ"}
        </button>
      </div>
    </div>
  );
}

export default memo(AICommandBar);
