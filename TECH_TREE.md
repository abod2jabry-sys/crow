# Video Editor — Tech Tree & Architecture

## System Overview

```
┌─────────────────────────────────────────────────────────────────────┐
│                        CLIENT (Browser)                             │
│                                                                     │
│  ┌──────────┐  ┌───────────┐  ┌──────────┐  ┌──────────────────┐  │
│  │ Upload   │  │ Dashboard │  │Processing│  │     Editor       │  │
│  │ Page     │──▶│  Page     │──▶│  Page    │──▶│     Page        │  │
│  └──────────┘  └───────────┘  └──────────┘  └──────────────────┘  │
│                                                  │                  │
│                              ┌────────────────────┼──────────┐      │
│                              ▼                    ▼          ▼      │
│                        ┌──────────┐  ┌──────────┐  ┌───────────┐  │
│                        │ Timeline │  │ Remotion │  │ AI Chat   │  │
│                        │          │  │ Player   │  │ + Voice   │  │
│                        └──────────┘  └──────────┘  └───────────┘  │
└────────────────────────────┬────────────────────────────────────────┘
                             │ HTTP / fetch
                             ▼
┌─────────────────────────────────────────────────────────────────────┐
│                     SERVER (Next.js API Routes)                     │
│                                                                     │
│  ┌─────────────────────────────────────────────────────────────┐   │
│  │                    /api/process (Pipeline)                   │   │
│  │  analyze → extract audio → enhance → silence detect →       │   │
│  │  transcribe → speech blocks → AI correct → AI decisions →   │   │
│  │  build segments → AI headlines → AI motion → fetch broll →  │   │
│  │  generate motion code → cut video → render                  │   │
│  └─────────────────────────────────────────────────────────────┘   │
│                                                                     │
│  ┌──────────────┐ ┌──────────────┐ ┌───────────────────────────┐  │
│  │  /api/project │ │ /api/upload  │ │  /api/video (streaming)   │  │
│  │  (CRUD + AI)  │ │ (chunked)   │ │                           │  │
│  └──────────────┘ └──────────────┘ └───────────────────────────┘  │
└────────────┬───────────────┬──────────────────┬─────────────────────┘
             │               │                  │
             ▼               ▼                  ▼
    ┌─────────────┐  ┌─────────────┐   ┌─────────────────┐
    │ External    │  │  Local      │   │  File System    │
    │ APIs        │  │  Processing │   │  (projects/)    │
    │             │  │             │   │                 │
    │ • OpenRouter│  │ • FFmpeg    │   │ • source.mp4   │
    │ • Groq      │  │ • Remotion  │   │ • audio.wav    │
    │ • Pexels    │  │ • Chromium  │   │ • *.json       │
    │ • Kie.ai    │  │             │   │ • broll/       │
    └─────────────┘  └─────────────┘   └─────────────────┘
```

---

## Directory Structure

```
video-editor/
├── src/
│   ├── app/
│   │   ├── page.js                    # Landing page (pricing, features)
│   │   ├── layout.js                  # Root layout + navbar
│   │   ├── globals.css                # Full design system (RTL, dark theme)
│   │   │
│   │   ├── upload/page.js             # Video upload interface
│   │   ├── dashboard/page.js          # Projects list
│   │   ├── processing/[id]/page.js    # Processing progress view
│   │   ├── preview/[id]/page.js       # Remotion preview
│   │   │
│   │   ├── editor/[id]/
│   │   │   ├── page.js                # Main editor (state management hub)
│   │   │   └── components/
│   │   │       ├── Timeline.jsx        # Timeline track editor
│   │   │       ├── AIChatPanel.jsx     # AI chat + voice input
│   │   │       ├── AICommandBar.jsx    # Quick command bar
│   │   │       ├── RemotionPlayerWrapper.jsx
│   │   │       ├── VideoPlayer.jsx     # Video playback
│   │   │       ├── TranscriptSidebar.jsx
│   │   │       ├── VisualsSidebar.jsx  # B-roll management
│   │   │       ├── EffectsSidebar.jsx  # Zoom, emoji, blur, color
│   │   │       ├── ExportPanel.jsx     # Render/export UI
│   │   │       ├── SettingsSidebar.jsx
│   │   │       ├── IconBar.jsx         # Top toolbar
│   │   │       ├── LeftPanel.jsx
│   │   │       ├── RightPanel.jsx
│   │   │       ├── helpers.js          # Time formatting, styles
│   │   │       ├── useProjectFetch.js  # Data fetching hook
│   │   │       └── useToast.js         # Notifications
│   │   │
│   │   └── api/                        # ← All backend logic
│   │       ├── process/
│   │       │   ├── route.js            # Main pipeline (14 steps)
│   │       │   └── ai-helpers.js       # AI prompt functions
│   │       ├── project/
│   │       │   ├── route.js            # Load/save project
│   │       │   ├── ai-command/route.js # AI chat commands
│   │       │   ├── ai-review/route.js  # Auto project review
│   │       │   ├── generate-broll/route.js    # AI video gen (Kie.ai)
│   │       │   ├── generate-emoji/route.js    # AI emoji overlay
│   │       │   ├── regenerate-motion/route.js # AI motion refresh
│   │       │   ├── search-stock/route.js      # Pexels search
│   │       │   ├── upload-broll/route.js      # Upload/download broll
│   │       │   ├── replace-broll/route.js
│   │       │   ├── update-broll/route.js
│   │       │   ├── update-timeline/route.js
│   │       │   ├── update-headline/route.js
│   │       │   ├── transitions/route.js
│   │       │   ├── key-point/route.js
│   │       │   ├── upload-audio/route.js
│   │       │   ├── waveform/route.js
│   │       │   └── progress/route.js
│   │       ├── upload/route.js
│   │       ├── upload-chunked/route.js
│   │       ├── video/route.js          # Video file streaming
│   │       └── voice-transcribe/route.js
│   │
│   └── remotion/
│       ├── index.js                    # Remotion entry
│       ├── Root.jsx                    # Root composition
│       ├── VideoComposition.jsx        # Main render logic
│       ├── CaptionStyles.jsx           # Caption themes
│       ├── MotionV2.jsx                # Motion graphics engine
│       ├── MotionLibrary.jsx           # Reusable animations
│       ├── MotionShowcase.jsx          # Demo
│       └── generated/
│           └── DynamicMotion.jsx
│
├── public/
│   ├── sounds/          # Shutter, riser, whoosh, hit SFX
│   ├── backgrounds/     # Stock background videos
│   ├── transition1.mp4
│   └── transition2.mp4
│
├── projects/            # Runtime project storage
│   └── {projectId}/
│       ├── source.mp4
│       ├── audio.wav
│       ├── enhanced_audio.wav
│       ├── video_info.json
│       ├── silences.json
│       ├── words.json
│       ├── speech_blocks.json
│       ├── segments_decision.json
│       ├── final_segments.json
│       ├── motion_codes.json
│       ├── ai_pass1.json
│       ├── captions.json
│       ├── cut_preview.mp4
│       ├── final_output.mp4
│       └── broll/
│
├── .env.local           # API keys
├── package.json
├── next.config.mjs
└── remotion.config.mjs
```

---

## Processing Pipeline (`/api/process`)

```
 INPUT: source.mp4
    │
    ▼
 ┌──────────────────┐
 │ Step 0: Analyze   │  FFmpeg (ffprobe)
 │ width, height,    │  → video_info.json
 │ fps, duration     │
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 1: Extract   │  FFmpeg
 │ Audio             │  Smart channel selection (loudest)
 │                   │  + loudnorm normalization
 │                   │  → audio.wav
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 1.5: Enhance │  FFmpeg
 │ Audio             │  highpass + lowpass + loudnorm
 │                   │  + compressor
 │                   │  → enhanced_audio.wav
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 2: Detect    │  FFmpeg (silencedetect)
 │ Silences          │  threshold: -25dB, min: 0.4s
 │                   │  → silences.json
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 3: Transcribe│  ☁️ Groq Whisper (primary)
 │                   │  ☁️ Speechmatics (fallback)
 │                   │  language: Arabic
 │                   │  → words.json
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 4: Build     │  Local (JS)
 │ Speech Blocks     │  Words → sentences (silence gaps)
 │                   │  → speech_blocks.json
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 5: AI Text   │  ☁️ OpenRouter (Claude)
 │ Correction        │  Fix Arabic text + detect repeats
 │                   │  internal_repeat_at detection
 │                   │  → speech_blocks.json (updated)
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 6: AI        │  ☁️ OpenRouter (Claude)
 │ Decisions         │  keep/remove per block
 │                   │  → segments_decision.json
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 7: Build     │  Local (JS)
 │ Final Segments    │  Apply decisions + trim repeats
 │                   │  Calculate outputStart/End
 │                   │  → final_segments.json
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 8: Headlines │  ☁️ OpenRouter (Claude)
 │                   │  3 headline suggestions
 │                   │  → ai_pass1.json
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 9: Motion    │  ☁️ OpenRouter (Claude)
 │ Proposals         │  Describe motion per segment
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 10: Fetch    │  ☁️ Pexels API (free)
 │ B-Roll            │  Auto-search + download
 │                   │  → broll/*.mp4
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 11: Motion   │  ☁️ OpenRouter (Claude)
 │ Code Generation   │  Convert descriptions → JSX code
 │                   │  → motion_codes.json
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 12: Cut      │  FFmpeg
 │ Preview           │  Concatenate kept segments
 │                   │  → cut_preview.mp4
 └────────┬─────────┘
          ▼
 ┌──────────────────┐
 │ Step 13: Render   │  Remotion (Chromium headless)
 │ Final Output      │  Captions + Motion + B-Roll +
 │                   │  Transitions + SFX + Zoom
 │                   │  → final_output.mp4
 └────────┴─────────┘
```

---

## Tech Stack

### Framework & Runtime
| Tech | Version | Role |
|------|---------|------|
| Next.js | 16.2.1 | App framework (App Router) |
| React | 19.2.4 | UI library |
| Node.js | 18+ | Server runtime |

### Video & Audio
| Tech | Version | Role | Runs On |
|------|---------|------|---------|
| Remotion | 4.0.441 | Video composition & render | CPU (Chromium) |
| FFmpeg | 5.3.0 (static) | Audio/video processing | CPU |
| fluent-ffmpeg | 2.1.3 | Node.js FFmpeg wrapper | CPU |

### External APIs
| Service | API | Cost | Used For |
|---------|-----|------|----------|
| OpenRouter | Claude Sonnet 4.6 | ~$3/$15 per M tokens | AI commands, corrections, decisions, motion, headlines, emoji, review |
| Groq | Whisper Large V3 | ~$0.006/min | Arabic transcription (primary) |
| Speechmatics | STT | Pay-per-minute | Transcription (fallback) |
| Pexels | Video Search | **Free** | Stock B-roll |
| Kie.ai | Video Gen (Runway) | ~$0.10-0.50/clip | AI-generated B-roll |

### Client-Side
| Tech | Role |
|------|------|
| Web Speech API | Real-time voice input (primary) |
| MediaRecorder API | Voice recording (fallback → Groq) |
| Remotion Player | In-browser video preview |
| CSS Custom Properties | Dark theme, RTL, glass morphism |

### Storage (Current)
| What | Where |
|------|-------|
| Project files | `projects/{id}/` on disk |
| Metadata | JSON files per project |
| Assets | `public/sounds/`, `public/backgrounds/` |
| Config | `.env.local` |

---

## API Routes Map

### Cloud APIs (Cost Money)
| Route | Method | Service | Est. Cost/Call |
|-------|--------|---------|----------------|
| `/api/process` | POST | Groq + OpenRouter + Pexels | ~$0.30 total |
| `/api/project/ai-command` | POST | OpenRouter (Claude) | ~$0.01 |
| `/api/project/ai-review` | POST | OpenRouter (Claude) | ~$0.01 |
| `/api/project/generate-broll` | POST | Kie.ai (Runway) | ~$0.10-0.50 |
| `/api/project/generate-emoji` | POST | OpenRouter (Claude) | ~$0.01 |
| `/api/project/regenerate-motion` | POST | OpenRouter (Claude) | ~$0.01 |
| `/api/project/search-stock` | POST | Pexels + OpenRouter (translate) | ~$0.005 |
| `/api/voice-transcribe` | POST | Groq Whisper | ~$0.003 |

### Local Only (Free)
| Route | Method | Tool | CPU Load |
|-------|--------|------|----------|
| `/api/upload` | POST | File System | Low |
| `/api/upload-chunked` | POST | File System | Low |
| `/api/video` | GET | File streaming | Low |
| `/api/project` | GET | File System (JSON) | Low |
| `/api/project/progress` | GET | File System | Low |
| `/api/project/update-timeline` | POST | File System | Low |
| `/api/project/update-headline` | POST | File System | Low |
| `/api/project/update-broll` | POST | File System | Low |
| `/api/project/replace-broll` | POST | File System | Low |
| `/api/project/upload-broll` | POST | File System + FFmpeg | Medium |
| `/api/project/upload-audio` | POST | File System | Low |
| `/api/project/transitions` | GET/POST | File System | Low |
| `/api/project/key-point` | GET/POST/DELETE | File System | Low |
| `/api/project/waveform` | GET | FFmpeg | Medium |

### Heavy Local Processing
| Route | Tool | CPU Load | Duration |
|-------|------|----------|----------|
| `/api/process` (Step 12: Cut) | FFmpeg | **High** | 10-30s |
| `/api/process` (Step 13: Render) | Remotion + Chromium | **Very High** | 2-10min |

---

## Editor State Architecture

```
page.js (State Hub)
│
├── project            # Full project data from server
├── decisions[]        # keep/remove per speech block
├── segments[]         # Final timeline segments
├── motionCodes[]      # Motion graphics per segment
├── captions[]         # Word-level timing
├── effects            # autoZoom, emoji, blur, colorCorrection
├── headline           # Title text + style
├── transitions[]      # Between-segment transitions
├── keyPoints[]        # Highlight moments
├── audioTracks[]      # Custom audio layers
│
├── aiMessages[]       # Chat history
├── aiCommand          # Current input text
├── aiProcessing       # Loading state
├── streamingText      # Streaming AI response
│
├── currentTime        # Playback position
├── isPlaying          # Play/pause state
├── renderProgress     # Export progress %
│
├── undoStack[]        # Undo history
├── redoStack[]        # Redo history
│
└── Passes state down to:
    ├── Timeline.jsx          (decisions, segments, currentTime)
    ├── RemotionPlayerWrapper (all render data)
    ├── AIChatPanel           (aiMessages, aiCommand)
    ├── TranscriptSidebar     (speechBlocks, decisions)
    ├── VisualsSidebar        (motionCodes, broll)
    ├── EffectsSidebar        (effects)
    └── ExportPanel           (renderProgress)
```

---

## Remotion Render Composition

```
VideoComposition.jsx
│
├── Source Video (OffthreadVideo)
│   └── Per-segment Sequences with trim
│
├── Auto Zoom (AutoZoomWrapper)
│   └── Alternating 1.15x scale per segment
│
├── B-Roll Overlays
│   └── Per motion code where type="broll"
│       ├── Transition in/out (whoosh SFX)
│       └── adjustMotionTiming (cut-gap rule)
│
├── Motion Graphics
│   └── Per motion code where type="motion"
│       ├── MotionV2 / DynamicMotion
│       └── adjustMotionTiming (cut-gap rule)
│
├── Captions (CaptionStyles.jsx)
│   ├── HookLayer (first 3-5s, word-by-word)
│   ├── Netflix style
│   ├── Creator style
│   └── WordByWord style
│
├── Headline Overlay
│
├── Emoji Overlays (timed)
│
├── Key Point Effects
│
├── Sound Effects
│   ├── Shutter (start + end)
│   ├── Riser (before hook ends)
│   ├── Hit sounds (per hook word)
│   └── Whoosh (B-roll transitions)
│
└── Background Music (optional audio tracks)
```

---

## Environment Variables

```env
# Required
OPENROUTER_API_KEY=     # Claude AI (commands, analysis, motion, headlines)
GROQ_API_KEY=           # Whisper (transcription + voice fallback)
PEXELS_API_KEY=         # Free stock video search

# Optional
CLAUDE_MODEL=           # Default: anthropic/claude-sonnet-4-6
KIE_API_KEY=            # AI video generation (Kie.ai/Runway)
SPEECHMATICS_API_KEY=   # Transcription fallback
```

---

## Scaling Bottlenecks

| Component | Current | Bottleneck | Solution |
|-----------|---------|------------|----------|
| Storage | Disk (`projects/`) | Single disk, fills up | → S3/R2 |
| Render | In-process Remotion | Blocks server, 1 at a time | → Worker queue (Fly.io) |
| Database | JSON files | No concurrent access | → PostgreSQL |
| Video serving | Direct file stream | Bandwidth limited | → CDN (CloudFront/R2) |
| API keys | Shared `.env` | Rate limits shared | → Per-user key rotation |
