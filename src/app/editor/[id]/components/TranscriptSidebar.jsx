"use client";
import { memo, useState } from "react";
import { formatTime } from "./helpers";

function TranscriptSidebar({ timelineItems, effectiveOriginalTime, updateSegment, seekTo, setSelectedItemIdx, removeWordsRange, restoreWordsRange, speechBlocks, projectId, project, setProject, refreshProject }) {
  const [activeTab, setActiveTab] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState("list"); // 'list' | 'paragraph' | 'words'
  const [expandedId, setExpandedId] = useState(null);
  const [selectedWords, setSelectedWords] = useState([]); // [{itemId, wordIdx, start, end, content}]
  const [editingWord, setEditingWord] = useState(null); // {itemId, wordIdx, start, end, content}
  const [editValue, setEditValue] = useState("");
  // م٦ (معكوس بطلب المستخدم): الوضع العادي = ضغطة على الكلمة تحدّدها للحذف.
  // زر «تعديل النصوص» عند تفعيله: الضغطة تفتح تحرير نص الكلمة.
  const [editMode, setEditMode] = useState(false);

  // Optimistic caption update — patch project.captions in place so the live
  // overlay reflects the change while the user is still typing. The server
  // round-trip (and subsequent refresh) re-syncs the truth.
  const patchCaptionsLocally = (start, end, oldText, newText) => {
    if (!setProject) return;
    setProject((prev) => {
      if (!prev?.captions) return prev;
      const captions = prev.captions.map((cap) => {
        if (!cap.words) return cap;
        let touched = false;
        const words = cap.words.map((w) => {
          const ws = w.globalStart ?? w.startTime;
          const we = w.globalEnd ?? w.endTime;
          if (Math.abs((ws ?? 0) - start) < 0.05 && Math.abs((we ?? 0) - end) < 0.05) {
            touched = true;
            return { ...w, text: newText };
          }
          return w;
        });
        if (!touched) return cap;
        // Rebuild the joined text from the patched words
        const text = words.map((w) => w.text || w.content).join(" ");
        return { ...cap, words, text };
      });
      return { ...prev, captions };
    });
  };

  const commitWordEdit = async () => {
    if (!editingWord || !editValue.trim() || editValue.trim() === editingWord.content) {
      setEditingWord(null);
      return;
    }
    const newText = editValue.trim();
    const { content: oldText, start, end } = editingWord;
    // Optimistic: caption updates in the live preview immediately.
    patchCaptionsLocally(start, end, oldText, newText);
    setEditingWord(null);
    try {
      const res = await fetch("/api/project/edit-caption-word", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, wordStartTime: start, wordEndTime: end, oldText, newText }),
      });
      if (res.ok && refreshProject) await refreshProject();
    } catch (e) {
      console.error("Word edit failed:", e);
    }
  };

  // Helper: get words for a given timeline item from speechBlocks (by time range).
  // Overlap-based matching: a word belongs to this clip if the majority (>50%)
  // of its duration falls inside the clip's [start,end] window. The old
  // "fully contained ±0.05s" check missed words that span the cut boundary —
  // user saw real spoken words rendered as struck-through (deleted) because
  // their start_time was a few hundred ms before the clip start.
  const getWordsForItem = (item) => {
    if (!speechBlocks) return [];
    const words = [];
    for (const block of speechBlocks) {
      if (!block.words) continue;
      for (const w of block.words) {
        const wStart = w.start_time;
        const wEnd = w.end_time;
        const wDur = Math.max(0.01, wEnd - wStart);
        const overlap = Math.max(0, Math.min(wEnd, item.end) - Math.max(wStart, item.start));
        if (overlap / wDur > 0.5) words.push(w);
      }
    }
    return words;
  };

  const isWordSelected = (itemId, wordIdx) =>
    selectedWords.some(s => s.itemId === itemId && s.wordIdx === wordIdx);

  const toggleWordSelection = (itemId, wordIdx, word) => {
    setSelectedWords(prev => {
      const existing = prev.find(s => s.itemId === itemId && s.wordIdx === wordIdx);
      if (existing) return prev.filter(s => !(s.itemId === itemId && s.wordIdx === wordIdx));
      return [...prev, { itemId, wordIdx, start: word.start_time, end: word.end_time, content: word.content }];
    });
  };

  const deleteSelectedWords = () => {
    if (selectedWords.length === 0) return;
    // Group by itemId, process contiguous ranges
    const byItem = {};
    for (const s of selectedWords) {
      if (!byItem[s.itemId]) byItem[s.itemId] = [];
      byItem[s.itemId].push(s);
    }
    for (const itemId of Object.keys(byItem)) {
      const list = byItem[itemId].sort((a, b) => a.wordIdx - b.wordIdx);
      // Find contiguous ranges
      const ranges = [];
      let cur = [list[0]];
      for (let i = 1; i < list.length; i++) {
        if (list[i].wordIdx === cur[cur.length - 1].wordIdx + 1) cur.push(list[i]);
        else { ranges.push(cur); cur = [list[i]]; }
      }
      ranges.push(cur);
      // Process ranges in reverse so indices stay valid
      for (const range of ranges.reverse()) {
        const firstW = range[0];
        const lastW = range[range.length - 1];
        const text = range.map(r => r.content).join(" ");
        removeWordsRange(itemId, firstW.start, lastW.end, text);
      }
    }
    setSelectedWords([]);
  };

  const filteredItems = timelineItems.filter(item => item.type !== 'silence').filter(item => {
    if (activeTab === 'kept') return item.type === 'keep';
    if (activeTab === 'removed') return item.type === 'remove';
    return true;
  }).filter(item => {
    if (!searchQuery.trim()) return true;
    return item.text?.toLowerCase().includes(searchQuery.toLowerCase());
  });

  return (
    <div className="transcript-list" style={{ display: "flex", flexDirection: "column", gap: "6px", padding: "10px" }}>
      <p style={{ fontSize: "12px", marginBottom: "6px", color: "#aeaeb2" }}>النص الكامل — انقر على أي جملة لمسحها أو إعادتها.</p>

      {/* Search */}
      <div style={{ marginBottom: "8px", position: "relative" }}>
        <input
          type="text"
          placeholder="بحث في التفريغ..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          style={{ width: "100%", padding: "7px 12px", borderRadius: "6px", border: "1px solid rgba(255,255,255,0.1)", background: "#272729", color: "#f5f5f7", fontSize: "12px", outline: "none", direction: "rtl" }}
        />
        {searchQuery && <button onClick={() => setSearchQuery("")} style={{ position: "absolute", left: "8px", top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: "#636366", cursor: "pointer", fontSize: "12px" }}>✕</button>}
      </div>

      {/* Top Controls: Filter (color-coded, no text — م٦) & View Mode */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px", flexWrap: "wrap", gap: "6px" }}>
        <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
          {[
            { id: 'all',     color: '#8e8e93', title: 'الكل' },
            { id: 'kept',    color: '#2ecc71', title: 'المُبقى' },
            { id: 'removed', color: '#e74c3c', title: 'المحذوف' },
          ].map(({ id, color, title }) => {
            const on = activeTab === id;
            return (
              <button
                key={id}
                onClick={() => setActiveTab(id)}
                title={title}
                style={{
                  width: "26px", height: "26px", borderRadius: "50%", cursor: "pointer",
                  background: on ? color : `${color}22`,
                  border: on ? `2px solid #fff` : `2px solid ${color}`,
                  boxShadow: on ? `0 0 0 2px ${color}` : "none",
                  display: "flex", alignItems: "center", justifyContent: "center",
                  transition: "all 0.12s ease", padding: 0,
                }}
              >
                {id === 'kept' && <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={on ? '#fff' : color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>}
                {id === 'removed' && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke={on ? '#fff' : color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg>}
                {id === 'all' && <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={on ? '#fff' : color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg>}
              </button>
            );
          })}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          {/* م٦ (معكوس): زر «تعديل النصوص» — يظهر فقط في الفقرة التفاعلية */}
          {viewMode === 'paragraph' && (
            <button
              onClick={() => { setEditMode((d) => !d); setSelectedWords([]); }}
              title={editMode ? "وضع التعديل مفعّل — اضغط أي كلمة لتعديل نصها" : "فعّل تعديل النصوص"}
              style={{
                display: "flex", alignItems: "center", gap: "4px", fontSize: "10px", fontWeight: 700,
                padding: "4px 8px", borderRadius: "6px", cursor: "pointer",
                background: editMode ? "#3498db" : "rgba(52,152,219,0.12)",
                color: editMode ? "#fff" : "#3498db",
                border: editMode ? "1px solid #3498db" : "1px solid rgba(52,152,219,0.4)",
              }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
              {editMode ? "تعديل النصوص ●" : "تعديل النصوص"}
            </button>
          )}
          <div style={{ display: "flex", background: "rgba(255,255,255,0.05)", borderRadius: "6px", padding: "2px" }}>
            <button onClick={() => setViewMode('list')} style={{ background: viewMode === 'list' ? 'rgba(255,255,255,0.1)' : 'transparent', border: 'none', borderRadius: '4px', padding: '4px 8px', color: viewMode === 'list' ? '#fff' : '#888', cursor: 'pointer', fontSize: "10px" }} title="عرض كقائمة">قائمة</button>
            <button onClick={() => setViewMode('paragraph')} style={{ background: viewMode === 'paragraph' ? 'rgba(255,165,0,0.15)' : 'transparent', border: 'none', borderRadius: '4px', padding: '4px 8px', color: viewMode === 'paragraph' ? '#ffa500' : '#888', cursor: 'pointer', fontSize: "10px", fontWeight: 600 }} title="فقرة تفاعلية — اضغط كلمة لمسحها، أو فعّل «تعديل النصوص» للتحرير">✏️ فقرة تفاعلية</button>
          </div>
        </div>
      </div>

      {/* Floating delete bar when words are selected */}
      {viewMode === 'paragraph' && selectedWords.length > 0 && (
        <div style={{ position: "sticky", top: 0, zIndex: 10, background: "rgba(231,76,60,0.95)", padding: "8px 12px", borderRadius: "6px", display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px", boxShadow: "0 2px 8px rgba(0,0,0,0.3)" }}>
          <span style={{ color: "#fff", fontSize: "12px", fontWeight: 600 }}>
            {selectedWords.length} كلمة محددة
          </span>
          <div style={{ display: "flex", gap: "6px" }}>
            <button onClick={() => setSelectedWords([])} style={{ padding: "4px 10px", fontSize: "11px", background: "rgba(255,255,255,0.2)", color: "#fff", border: "none", borderRadius: "4px", cursor: "pointer" }}>إلغاء</button>
            <button onClick={deleteSelectedWords} style={{ padding: "4px 10px", fontSize: "11px", background: "#fff", color: "#e74c3c", border: "none", borderRadius: "4px", cursor: "pointer", fontWeight: 700 }}>✂️ حذف المحدد</button>
          </div>
        </div>
      )}

      {viewMode === 'paragraph' ? (
        <div style={{ direction: "rtl", fontSize: "14px" }}>
          {/* Short hint — no big banner */}
          <p style={{ fontSize: "11px", color: "#8e8e93", margin: "0 0 8px", padding: "0 4px" }}>
            {editMode ? (
              <><span style={{ color: "#3498db", fontWeight: 700 }}>وضع التعديل مفعّل</span> — اضغط أي كلمة لتعديل نصها.</>
            ) : (
              <><span style={{ color: "#fc8181" }}>اضغط</span> على أي كلمة = تحديدها للمسح · فعّل <span style={{ color: "#3498db" }}>تعديل النصوص</span> فوق عشان تعدّل الكلام</>
            )}
            <br />
            <span style={{ color: "#2ecc71" }}>✓ التعديل يُحدّث الكابشن في الفيديو مباشرة</span>
          </p>

          {/* Single flowing paragraph — all clips read as continuous text.
              Words are inline; no boxes. Hover reveals subtle underline + pencil.
              Removed segments appear struck-through, kept segments normal. */}
          <div style={{
            lineHeight: "2.1",
            color: "#e5e5e7",
            padding: "6px 4px",
            textAlign: "justify",
            wordSpacing: "0.05em",
          }}>
            {filteredItems.map((item, itemIdx) => {
              const isRemoved = item.type === 'remove';
              const words = getWordsForItem(item);

              // ك١: المقطع المحذوف يُرسم كلمة-بكلمة — ضغط كلمة يرجّعها هي وحدها
              // (عبر restoreWordsRange الذي يقسّم المحذوف). لو ما فيه كلمات
              // (fallback) نرجّع المقطع كامل بالضغط.
              if (isRemoved) {
                if (words.length === 0 || !restoreWordsRange) {
                  return (
                    <span
                      key={item.id}
                      onClick={() => { updateSegment(item.id, 'type', 'keep'); seekTo(item.start); }}
                      style={{ cursor: "pointer", color: "#fc8181", textDecoration: "line-through", opacity: 0.6 }}
                      title="انقر لإرجاع هذا المقطع"
                    >{item.text}{" "}</span>
                  );
                }
                return (
                  <span key={item.id}>
                    {words.map((w, wi) => (
                      <span
                        key={`${item.id}-rw-${wi}`}
                        onClick={(e) => { e.stopPropagation(); restoreWordsRange(item.id, w.start_time, w.end_time, w.content); }}
                        className="transcript-inline-word"
                        style={{ cursor: "pointer", color: "#fc8181", textDecoration: "line-through", opacity: 0.6 }}
                        title="انقر لإرجاع هذه الكلمة وحدها"
                      >{w.content} </span>
                    ))}
                  </span>
                );
              }

              // Kept clips — render each word as inline span with click/edit
              if (words.length === 0) {
                return <span key={item.id} style={{ color: "#e5e5e7" }}>{item.text} </span>;
              }

              return (
                <span key={item.id}>
                  {words.map((w, wi) => {
                    const sel = isWordSelected(item.id, wi);
                    const isNow = effectiveOriginalTime >= w.start_time && effectiveOriginalTime <= w.end_time;
                    const isEditing = editingWord && editingWord.itemId === item.id && editingWord.wordIdx === wi;

                    if (isEditing) {
                      return (
                        <input
                          key={`${item.id}-edit-${wi}`}
                          autoFocus
                          value={editValue}
                          onChange={(e) => {
                            const next = e.target.value;
                            setEditValue(next);
                            // Live preview: patch the caption as the user types
                            // so the video shows the new text without waiting
                            // for Enter / blur.
                            if (editingWord && next.trim()) {
                              patchCaptionsLocally(editingWord.start, editingWord.end, editingWord.content, next.trim());
                            }
                          }}
                          onBlur={commitWordEdit}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") { e.preventDefault(); commitWordEdit(); }
                            if (e.key === "Escape") { e.preventDefault(); setEditingWord(null); }
                          }}
                          size={Math.max(4, editValue.length + 1)}
                          style={{
                            display: "inline",
                            padding: "0 4px",
                            borderRadius: "3px",
                            background: "rgba(52,152,219,0.25)",
                            border: "1px solid #3498db",
                            color: "#fff",
                            fontSize: "14px",
                            fontFamily: "inherit",
                            direction: "rtl",
                            outline: "none",
                            margin: "0 1px",
                            verticalAlign: "baseline",
                          }}
                        />
                      );
                    }

                    const startEdit = () => {
                      setEditingWord({ itemId: item.id, wordIdx: wi, start: w.start_time, end: w.end_time, content: w.content });
                      setEditValue(w.content);
                    };

                    return (
                      <span
                        key={`${item.id}-w-${wi}`}
                        // م٦: ضغطة واحدة = تعديل (الوضع العادي) أو تحديد للحذف
                        // معكوس: الوضع العادي = تحديد للحذف؛ وضع التعديل = تحرير.
                        onClick={(e) => { e.stopPropagation(); if (editMode) startEdit(); else toggleWordSelection(item.id, wi, w); }}
                        onDoubleClick={(e) => { e.stopPropagation(); startEdit(); }}
                        className="transcript-inline-word"
                        style={{
                          cursor: editMode ? "text" : "crosshair",
                          color: sel ? "#fff" : (isNow ? "#ffa500" : "#e5e5e7"),
                          background: sel ? "rgba(231,76,60,0.75)" : (isNow ? "rgba(255,165,0,0.12)" : "transparent"),
                          textDecoration: sel ? "line-through" : "none",
                          fontWeight: isNow ? 600 : 400,
                          borderRadius: sel ? "3px" : 0,
                          padding: sel ? "0 3px" : 0,
                          transition: "background 0.1s ease, color 0.1s ease",
                        }}
                        title={editMode ? "اضغط لتعديل الكلمة" : "اضغط لتحديد الكلمة للحذف"}
                      >
                        {w.content}
                      </span>
                    );
                  }).reduce((acc, el, i) => {
                    // Inject a regular space between words so the line flows naturally
                    if (i > 0) acc.push(<span key={`${item.id}-sp-${i}`}> </span>);
                    acc.push(el);
                    return acc;
                  }, [])}{" "}
                </span>
              );
            })}
          </div>

          {/* Hover CSS — subtle underline so users know words are clickable */}
          <style>{`
            .transcript-inline-word:hover {
              background: rgba(255,165,0,0.18) !important;
              border-bottom: 1px dashed rgba(255,165,0,0.6);
            }
          `}</style>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
          {filteredItems.map((item) => {
            const originalIndex = timelineItems.findIndex(t => t.id === item.id) + 1;
            const isActive = effectiveOriginalTime >= item.start && effectiveOriginalTime <= item.end;
            const isRemoved = item.type === 'remove';
            return (
              <div
                key={item.id}
                style={{
                  padding: "10px 12px",
                  borderRadius: "8px",
                  border: isActive ? "2px solid #d1d1d6" : isRemoved ? "1px solid rgba(255,80,80,0.35)" : "1px solid rgba(255,255,255,0.08)",
                  background: isActive ? "rgba(255,255,255,0.1)" : isRemoved ? "rgba(255,60,60,0.1)" : "rgba(46,204,113,0.06)",
                  opacity: isRemoved ? 0.75 : 1,
                  cursor: "pointer",
                  transition: "all 0.15s ease",
                  direction: "rtl",
                }}
                onClick={() => {
                  const sortedIdx = timelineItems.findIndex(t => t.id === item.id);
                  setSelectedItemIdx(sortedIdx >= 0 ? sortedIdx : null);
                  seekTo(item.start);
                }}
              >
                {/* Top row: time + badge + button */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "6px" }}>
                  <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                    <span style={{ fontSize: "10px", background: "rgba(255,255,255,0.1)", padding: "2px 5px", borderRadius: "4px" }}>مقطع {originalIndex}</span>
                    <span style={{ fontSize: "10px", color: "#636366", fontVariantNumeric: "tabular-nums", direction: "ltr" }}>
                      {formatTime(item.start)} - {formatTime(item.end)}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: "5px", alignItems: "center" }}>
                    <span style={{ fontSize: "10px", fontWeight: "700", color: isRemoved ? '#e74c3c' : '#2ecc71' }}>
                      {isRemoved ? "محذوف" : "مُبقى"}
                    </span>
                    <button
                      style={{
                        padding: "2px 8px", fontSize: "11px", borderRadius: "4px", cursor: "pointer",
                        background: isRemoved ? 'rgba(46,204,113,0.15)' : 'rgba(231,76,60,0.15)',
                        color: isRemoved ? '#2ecc71' : '#e74c3c',
                        border: "none",
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        updateSegment(item.id, 'type', isRemoved ? 'keep' : 'remove');
                      }}
                    >
                      {isRemoved ? 'إعادة' : 'حذف'}
                    </button>
                  </div>
                </div>

                {/* Main text */}
                <p style={{
                  margin: "0",
                  color: "#e5e5e7",
                  textDecoration: isRemoved ? 'line-through' : 'none',
                  lineHeight: "1.6",
                  fontSize: "13px",
                  direction: "rtl",
                  wordBreak: "break-word",
                }}>
                  {item.text}
                </p>

                {/* Reason */}
                {item.reason && isRemoved && (
                  <span style={{ fontSize: "11px", color: "#f87171", marginTop: "4px", display: "block" }}>
                    سبب: {item.reason}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default memo(TranscriptSidebar);
