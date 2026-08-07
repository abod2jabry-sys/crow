"use client";
import { memo, useState, useEffect } from "react";
import TranscriptSidebar from "./TranscriptSidebar";
import VisualsSidebar from "./VisualsSidebar";
import MotionLibrarySidebar from "./MotionLibrarySidebar";
import SettingsSidebar from "./SettingsSidebar";
import EffectsSidebar from "./EffectsSidebar";
import ExportPanel from "./ExportPanel";
import HookSidebar from "./HookSidebar";

const PANEL_TITLES = {
  transcript: "التفريغ والقص",
  media: "الميديا",
  motion: "موشن (قوالب جاهزة)",
  hook: "الهوك (افتتاحية الفيديو)",
  // «الإعدادات» و«الصوت والتأثيرات» صارا تبويباً واحداً.
  effects: "الإعدادات والتأثيرات",
  settings: "الإعدادات والتأثيرات",
  export: "تصدير الفيديو",
};

function LeftPanel({ activePanel, onClose, panelProps }) {
  // Use a local state to keep the panel content visible while sliding out
  const [internalPanel, setInternalPanel] = useState(activePanel);

  useEffect(() => {
    if (activePanel) setInternalPanel(activePanel);
  }, [activePanel]);

  // توافق خلفي: مشاريع محفوظ فيها التبويب القديم "effects" تُفتح على المدمج.
  const isSettings = activePanel === "settings" || activePanel === "effects";

  return (
    <div className={`left-panel ${!activePanel ? 'closed' : ''}`}>
      <div className="left-panel-header">
        <h3>{PANEL_TITLES[internalPanel] || ""}</h3>
        <button className="left-panel-close" onClick={onClose}>✕</button>
      </div>
      <div className="left-panel-body">
        {internalPanel === "transcript" && (
          <TranscriptSidebar
            timelineItems={panelProps.timelineItems}
            effectiveOriginalTime={panelProps.effectiveOriginalTime}
            updateSegment={panelProps.updateSegment}
            seekTo={panelProps.seekTo}
            setSelectedItemIdx={panelProps.setSelectedItemIdx}
            removeWordsRange={panelProps.removeWordsRange}
            restoreWordsRange={panelProps.restoreWordsRange}
            speechBlocks={panelProps.project?.speechBlocks}
            projectId={panelProps.projectId}
            project={panelProps.project}
            setProject={panelProps.setProject}
            refreshProject={async () => {
              try {
                const proj = await fetch(`/api/project?id=${panelProps.projectId}`).then(r => r.json());
                panelProps.setProject(proj);
              } catch {}
            }}
          />
        )}
        {activePanel === "media" && (
          <VisualsSidebar
            project={panelProps.project}
            setProject={panelProps.setProject}
            projectId={panelProps.projectId}
            effectiveOriginalTime={panelProps.effectiveOriginalTime}
            generatingBroll={panelProps.generatingBroll}
            regenerating={panelProps.regenerating}
            setRegenerating={panelProps.setRegenerating}
            seekTo={panelProps.seekTo}
            toast={panelProps.toast}
            setPreviewVideoUrl={panelProps.setPreviewVideoUrl}
            handleSaveAndRebuild={panelProps.handleSaveAndRebuild}
          />
        )}
        {activePanel === "motion" && (
          <MotionLibrarySidebar
            projectId={panelProps.projectId}
            project={panelProps.project}
            setProject={panelProps.setProject}
            effectiveOriginalTime={panelProps.effectiveOriginalTime}
            seekTo={panelProps.seekTo}
            toast={panelProps.toast}
            handleSaveAndRebuild={panelProps.handleSaveAndRebuild}
          />
        )}
        {activePanel === "hook" && (
          <HookSidebar
            hookStyle={panelProps.hookStyle}
            setHookStyle={panelProps.setHookStyle}
            headlineStyle={panelProps.headlineStyle}
            setHeadlineStyle={panelProps.setHeadlineStyle}
            headlineYPosition={panelProps.headlineYPosition}
            setHeadlineYPosition={panelProps.setHeadlineYPosition}
            headlineXPosition={panelProps.headlineXPosition}
            setHeadlineXPosition={panelProps.setHeadlineXPosition}
            headlineScale={panelProps.headlineScale}
            setHeadlineScale={panelProps.setHeadlineScale}
            seekTo={panelProps.seekTo}
            project={panelProps.project}
            setProject={panelProps.setProject}
            projectId={panelProps.projectId}
            toast={panelProps.toast}
          />
        )}
        {isSettings && (
          <>
            <SettingsSidebar
              project={panelProps.project}
              setProject={panelProps.setProject}
              projectId={panelProps.projectId}
              captionStyle={panelProps.captionStyle}
              setCaptionStyle={panelProps.setCaptionStyle}
              captionTick={panelProps.captionTick}
              setCaptionTick={panelProps.setCaptionTick}
              captionYPosition={panelProps.captionYPosition}
              setCaptionYPosition={panelProps.setCaptionYPosition}
              captionScale={panelProps.captionScale}
              setCaptionScale={panelProps.setCaptionScale}
              captionBlend={panelProps.captionBlend}
              setCaptionBlend={panelProps.setCaptionBlend}
              hlText={panelProps.hlText}
              setHlText={panelProps.setHlText}
              hlBg={panelProps.hlBg}
              setHlBg={panelProps.setHlBg}
              headlineYPosition={panelProps.headlineYPosition}
              setHeadlineYPosition={panelProps.setHeadlineYPosition}
              headlineXPosition={panelProps.headlineXPosition}
              setHeadlineXPosition={panelProps.setHeadlineXPosition}
              headlineScale={panelProps.headlineScale}
              setHeadlineScale={panelProps.setHeadlineScale}
              headlineStyle={panelProps.headlineStyle}
              setHeadlineStyle={panelProps.setHeadlineStyle}
              fontId={panelProps.fontId}
              setFontId={panelProps.setFontId}
              logoUrl={panelProps.logoUrl}
              setLogoUrl={panelProps.setLogoUrl}
              logoPosition={panelProps.logoPosition}
              setLogoPosition={panelProps.setLogoPosition}
              toast={panelProps.toast}
              colorSettings={panelProps.colorSettings}
              setColorSettings={panelProps.setColorSettings}
            />
            {/* خانات «الصوت والتأثيرات» صارت هنا نفس المكان (بلور/زوم/خلفية/صوت). */}
            <EffectsSidebar
              effectsSettings={panelProps.effectsSettings}
              setEffectsSettings={panelProps.setEffectsSettings}
              backgroundOverlay={panelProps.backgroundOverlay}
              setBackgroundOverlay={panelProps.setBackgroundOverlay}
              project={panelProps.project}
              setProject={panelProps.setProject}
              setVideoKey={panelProps.setVideoKey}
              projectId={panelProps.projectId}
              toast={panelProps.toast}
            />
          </>
        )}
        {activePanel === "export" && (
          <ExportPanel
            projectId={panelProps.projectId}
            captionStyle={panelProps.captionStyle}
            captionTick={panelProps.captionTick}
            captionYPosition={panelProps.captionYPosition}
            hookStyle={panelProps.hookStyle}
            backgroundOverlay={panelProps.backgroundOverlay}
            headlineYPosition={panelProps.headlineYPosition}
            headlineXPosition={panelProps.headlineXPosition}
            headlineScale={panelProps.headlineScale}
            headlineStyle={panelProps.headlineStyle}
            fontId={panelProps.fontId}
            logoUrl={panelProps.logoUrl}
            logoPosition={panelProps.logoPosition}
            rendering={panelProps.rendering}
            setRendering={panelProps.setRendering}
            renderProgress={panelProps.renderProgress}
            setRenderProgress={panelProps.setRenderProgress}
            exportStage={panelProps.exportStage}
            setExportStage={panelProps.setExportStage}
            exportedVideoUrl={panelProps.exportedVideoUrl}
            setExportedVideoUrl={panelProps.setExportedVideoUrl}
            toast={panelProps.toast}
            colorSettings={panelProps.colorSettings}
            effectsSettings={panelProps.effectsSettings}
            hasUnsavedChanges={panelProps.hasUnsavedChanges}
            handleSaveAndRebuild={panelProps.handleSaveAndRebuild}
          />
        )}
      </div>
    </div>
  );
}

export default memo(LeftPanel);
