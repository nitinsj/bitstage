# Architecture Documentation

## System Overview
The pipeline follows a **Sequential Rendering Pipeline** architecture. It transforms structured web code into a finished multimedia container.

## Data Flow Diagram
`HTML/CSS (Source)` $\rightarrow$ `Puppeteer (Renderer)` $\rightarrow$ `PNG Frame Sequence` $\rightarrow$ `FFmpeg (Assembler)` $\rightarrow$ `.mp4 (Final Product)`

## Component Breakdown

### 1. The Content Engine (Input)
The input consists of standard web files:
- `index.html`: Contains the structural elements and CSS animations.
- *Future expansion*: An LLM would generate this file based on a text prompt.

### 2. The Rendering Agent (`render.js`)
This is the orchestrator. Its responsibilities include:
- **Environment Setup**: Cleaning up old frames/videos and ensuring audio dependencies exist.
- **Browser Automation**: Launching Puppeteer, navigating to the local HTML file, and setting the viewport (e.g., 720p).
- **Frame Capture Loop**: Iterating through a calculated number of frames based on `FPS * Duration` and saving them as high-quality PNGs.
- **Dependency Management**: Creating placeholder audio files if real voiceovers or music are missing, ensuring the pipeline never breaks during testing.

### 3. The Media Assembler (FFmpeg)
The final stage uses FFmpeg to perform two critical tasks:
- **Image-to-Video Conversion**: Reading the PNG sequence and encoding it using the `libx264` codec.
- **Audio Layering (Complex Filter)**:
    - **Stream 1**: Voiceover (`input:1`) at 100% volume.
    - **Stream 2**: Background Music (`input:2`) at a reduced volume (e.g., 15%) to prevent masking the voiceover.
    - **Result**: A single `amix` audio stream where both tracks are balanced.

## Design Principles
- **Decoupling**: The animation logic is entirely decoupled from the rendering technology. You can change the CSS without touching the Node.js code.
- **Idempotency**: Running the script multiple times cleans up previous artifacts, ensuring a fresh start every time.
- **Resilience**: The use of dummy audio prevents pipeline failure in development environments.
