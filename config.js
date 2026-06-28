/**
 * config.js — Central configuration for the HTML-to-Video pipeline.
 * All runtime settings live here. Override via environment variables.
 */
module.exports = {
  lmStudio: {
    // LM Studio local server (start it from the LM Studio app, then enable local server)
    host: process.env.LM_STUDIO_HOST || 'http://localhost:1234',
    // The model loaded in LM Studio
    model: process.env.LM_MODEL || 'google/gemma-4-26b-a4b',
    // Use a separate model for HTML code generation if you want (e.g. a coder model)
    // Set to null to reuse the same model as above
    htmlModel: process.env.LM_HTML_MODEL || null,
    // Timeout for LLM calls in milliseconds
    // 300s recommended for 26B+ models on complex HTML generation
    timeoutMs: parseInt(process.env.LM_TIMEOUT_MS) || 300000,
  },

  video: {
    width: 1920,
    height: 1080,
    fps: 30,
    // Default scene duration if the LLM doesn't specify one
    defaultSceneDurationSeconds: 8,
  },

  pipeline: {
    // How many scene HTMLs to generate in parallel.
    // Keep low (2-3) for local LLMs to avoid memory pressure.
    htmlConcurrency: parseInt(process.env.HTML_CONCURRENCY) || 2,
    // How many times to retry if the LLM returns invalid output
    maxRetries: 2,
    // How many scenes to RENDER in parallel.
    // M4 Max has 14 cores — 4 parallel Puppeteer pages is a safe sweet spot
    // (each headless Chrome page uses ~1-2 CPU cores for screenshot capture).
    // Increase to 6 if you have 64GB+ unified memory.
    renderConcurrency: parseInt(process.env.RENDER_CONCURRENCY) || 4,
    // Where generated scene files live
    scenesDir: 'scenes',
    framesDir: 'frames',
    outputFile: 'output.mp4',
  },

  performance: {
    // Use Apple VideoToolbox GPU encoder instead of software libx264.
    // On M4 Max this is ~8× faster with identical quality.
    useVideoToolbox: process.env.USE_VIDEOTOOLBOX !== 'false', // default ON
    // Allow Chrome to use Apple Metal GPU for CSS rendering.
    // Remove --disable-gpu so the M4 GPU accelerates blur/gradient/shadow rendering.
    // Set to false only if you see rendering glitches.
    useMetalGPU: process.env.USE_METAL_GPU !== 'false', // default ON
    // Intermediate frame format.
    // 'png' = lossless (slower writes, larger disk) | 'jpeg' = fast, tiny quality loss
    frameFormat: process.env.FRAME_FORMAT || 'png',
  },

  templates: {
    // Allows injecting external utility scripts like GSAP for high-end scripting
    useAdvancedAnimations: true,
    // Pre-approved script tags that htmlGenerator validation will permit
    allowedScripts: [
      "https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"
    ]
  }
};
