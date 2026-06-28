# HTML-to-Video Pipeline (PoC)

## Overview
This project is a proof-of-concept (PoC) pipeline designed to automate the creation of short, kid-friendly YouTube videos (2-10 minutes). The core innovation is using web technologies (**HTML5**, **CSS3**, and **JavaScript**) as the animation engine, which allows for highly programmatic, scalable, and easily modifiable visual content.

## Project Intent
The goal is to bridge the gap between web development and video production. By treating "video frames" as "browser screenshots," we can use LLMs (Large Language Models) to generate HTML/CSS code that describes a scene, which this pipeline then renders into a high-quality `.mp4` file.

## Core Technologies & Architecture
- **Node.js**: The runtime environment for orchestration.
- **Puppeteer**: A headless Chrome/Chromium instance used to render the HTML animation and capture frames at a specific FPS.
- **FFmpeg**: The heavy lifter for media processing. It stitches captured PNG frames into a video stream and performs complex audio mixing (layering voiceovers over background music).
- **HTML5/CSS3 & GSAP**: The visual engine used for all animations, character movements, and scene transitions. The project exclusively uses **GSAP 3.12.5** for cinematic master timelines, staggered entrances, and butter-smooth easing.
- **Rich Aesthetic Style Engine**: Enforces premium design standards (glassmorphism, organic motion, dynamic gradients, modern typography) via a dynamic style guide injected into the LLM context.
- **Intelligent Local LLM Management**: Designed for **LM Studio**. It queries active models (via `/api/v1/models`) to seamlessly use whatever is already loaded in memory, avoiding redundant loading and saving VRAM.
- **Robust Concurrency & Timeout Handling**: Incorporates semaphore-based concurrency limits for heavy LLM calls, and a fail-fast mechanism with configurable extended timeouts (up to 300s) to prevent cascading retry loops.

## Quick Start

### 1. Prerequisites
- Install [Node.js](https://nodejs.org/) (v22+ recommended)
- Install [FFmpeg](https://ffmpeg.org/) (must be available in your system PATH)
- Run **LM Studio** and enable the **Local Server** (default `http://localhost:1234`) with your choice of model loaded (e.g., `google/gemma-4-26b-a4b`).

### 2. Setup
```bash
npm install
```

### 3. Run the End-to-End Pipeline
To generate a script, build HTML scenes, capture frames, and render the final MP4 video in one go:
```bash
# Basic run
npm run generate "The Solar System for kids"

# Custom duration, style, and audience configurations
npm run generate "How Volcanoes Work" -- --duration=5 --style=documentary --audience=teens
```

---

## Common Scenarios & Copy-Paste Commands

Here is a comprehensive set of command-line variations for common creation and testing scenarios:

### 🎭 Creation Scenarios
```bash
# 1. Standard Kid-Explainer (Default duration: 3 mins, kids audience)
npm run generate "Why is the ocean salty?"

# 2. Cinematic Documentary (5 mins, target audience: teens)
npm run generate "The Rise and Fall of the Roman Empire" -- --duration=5 --style=cinematic --audience=teens

# 3. Quick Short Form / Teaser (1 min, target audience: adults, documentary style)
npm run generate "How quantum computing works in simple terms" -- --duration=1 --style=documentary --audience=adults
```

### 🛠️ Execution & Testing Scenarios
```bash
# 4. Phase 1 Only: Generate script only (Inspect / edit the script.json before generating code)
npm run generate "History of the internet" -- --script-only

# 5. Phase 2 Only: Generate script and HTML code, but skip Puppeteer frame rendering
npm run generate "Photosynthesis explained" -- --html-only

# 6. Phase 3 Only: Re-render frames and video from existing local HTML files (No LLM API calls)
node pipeline.js --project=why_is_the_ocean_salty --render-only

# 7. Granular Generation: Regenerate only a specific scene's HTML (e.g., scene 3) using existing script
node pipeline.js --html-only --scene=3 --project=why_is_the_ocean_salty
```

### 🏎️ M4 Max Performance Tuning
```bash
# 8. Speed Mode: Render 6 scenes at once, using hardware encoding and JPEG frames (Faster captures)
RENDER_CONCURRENCY=6 FRAME_FORMAT=jpeg npm run generate "The physics of black holes"

# 9. High Quality Mode: Lossless PNG frame rendering using Metal GPU acceleration
USE_METAL_GPU=true FRAME_FORMAT=png npm run generate "The architecture of ancient Egypt"
```

---

## Command Reference

The orchestrator CLI accepts the following options:

| Flag | Description |
|---|---|
| `--project=<name>` | Override the default output folder name (defaults to slugified topic). |
| `--duration=<minutes>` | Set target video length in minutes (default: `3`). |
| `--style=<style>` | Video style theme: `educational`, `cinematic`, or `documentary`. |
| `--audience=<audience>` | Visual targeting audience: `kids`, `teens`, or `adults`. |
| `--scene=<number_or_id>` | Regenerate/generate HTML for a specific scene index or ID (e.g. `3`, `03`, or `scene_03`). |
| `--script-only` | Stops after writing the JSON script plan. |
| `--html-only` | Stops after generating HTML/CSS animations. |
| `--render-only` | Skips LLM calls completely and renders using existing assets. |

### Intermediate Actions
```bash
# Just update/re-render scenes for an existing project without using LLM calls again
node pipeline.js --project=the_solar_system_for_kids --render-only

# Wipe temporary frames, scenes, and generated assets
npm run clean
```

---

## Multi-core & GPU Parallelism (M4 Max)

The pipeline is optimized for Apple Silicon (M4 Max / Pro) to leverage unified memory hardware:
- **Parallel Capture:** Renders multiple scenes concurrently in Puppeteer pages.
- **Metal Acceleration:** Puppeteer utilizes Apple Metal GPU pipelines for rendering filters, blurs, and shadows.
- **Hardware Encoding:** Leverages Apple VideoToolbox (`h264_videotoolbox`) for ultra-fast hardware MP4 generation.

### Config Settings & Env Overrides
Adjust performance behavior in `config.js` or via environment variables:
```bash
# Render 6 scenes in parallel and force software encoding
RENDER_CONCURRENCY=6 USE_VIDEOTOOLBOX=false npm run generate "Deep Space Voyage"
```

## Directory Structure

Each run isolates its files inside the `projects/` directory to prevent resource mixing:
```
projects/
└── your_video_slug/
    ├── output.mp4            # Final rendered video
    ├── background_music.mp3  # Background track template
    ├── voiceover.mp3         # Voice narration track template
    └── scenes/
        ├── script.json       # Generated multi-scene JSON script
        ├── scene_01.html     # Scene 1 HTML/CSS/GSAP composition
        └── scene_01_narration.txt # Scene 1 text script for TTS
```
