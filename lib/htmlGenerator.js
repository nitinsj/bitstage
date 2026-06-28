/**
 * lib/htmlGenerator.js — Stage 2 of the pipeline.
 * For each scene in the script, calls the local LLM to produce a self-contained HTML animation.
 * Runs scenes concurrently (up to config.pipeline.htmlConcurrency) with retry on bad output.
 */
const fs = require('fs-extra');
const path = require('path');
const { call } = require('./llm');
const config = require('../config');

const SYSTEM_PROMPT_PATH = path.join(__dirname, '../templates/system-html.txt');
const EXAMPLE_SCENE_PATH = path.join(__dirname, '../templates/example-scene.html');

/**
 * Generate HTML files for all scenes in parallel (with concurrency limit).
 *
 * @param {Array}  scenes    — from scriptWriter output
 * @param {string} scenesDir — directory to write scene_XX.html files into
 * @returns {string[]}       — list of HTML file paths generated
 */
async function generateAllSceneHTMLs(scenes, scenesDir) {
    console.log(`\n🎨 [HTML Generator] Generating ${scenes.length} scene HTML files...`);
    console.log(`   Concurrency: ${config.pipeline.htmlConcurrency} at a time\n`);

    await fs.ensureDir(scenesDir);

    const systemPrompt = await fs.readFile(SYSTEM_PROMPT_PATH, 'utf8');
    const exampleHTML  = await fs.readFile(EXAMPLE_SCENE_PATH,  'utf8');

    // Build a compact visual style guide from the FULL script.
    // This is the key to consistency: instead of passing previous scene HTML
    // (expensive, grows with video length), we distill a small, fixed "contract"
    // that every scene must adhere to. Each LLM call stays small and stateless.
    const styleGuide = buildStyleGuide(scenes);
    console.log(`   📐 Style guide: font=${styleGuide.fontFamily}, bg=${styleGuide.bgColor}, accent=${styleGuide.accentColor}`);

    // Semaphore: run at most N scenes at once
    const results = await runWithConcurrency(
        scenes,
        config.pipeline.htmlConcurrency,
        (scene, index) => {
            const useIndex = typeof scene.originalIndex === 'number' ? scene.originalIndex : index;
            return generateOneSceneHTML(scene, useIndex, scenesDir, systemPrompt, exampleHTML, styleGuide);
        },
    );

    const successful = results.filter(r => r.status === 'fulfilled').map(r => r.value);
    const failed     = results.filter(r => r.status === 'rejected');

    if (failed.length > 0) {
        console.warn(`\n   ⚠️  ${failed.length} scene(s) failed HTML generation:`);
        // Show the actual scene ID/title, not just array position
        failed.forEach(f => {
            const label = f.sceneId ? `[${f.sceneId}] ` : '';
            console.warn(`      ${label}${f.reason?.message?.split('\n')[0]}`);
        });
    }

    console.log(`\n   ✅ HTML generation complete: ${successful.length}/${scenes.length} scenes`);
    return successful;
}

/**
 * Generate HTML for a single scene with retry.
 */
async function generateOneSceneHTML(scene, index, scenesDir, systemPrompt, exampleHTML, styleGuide) {
    const paddedNum = String(index + 1).padStart(2, '0');
    const filename  = `scene_${paddedNum}.html`;
    const filePath  = path.join(scenesDir, filename);

    // Skip if already exists (resumability)
    if (await fs.pathExists(filePath)) {
        console.log(`   ⏭️  [${filename}] Already exists, skipping.`);
        return filePath;
    }

    console.log(`   🖌️  [${filename}] Generating "${scene.title}"...`);

    const userPrompt = buildHTMLPrompt(scene, exampleHTML, styleGuide);
    const htmlModel  = config.lmStudio.htmlModel || config.lmStudio.model;

    let html;
    for (let attempt = 1; attempt <= config.pipeline.maxRetries + 1; attempt++) {
        try {
            const raw = await call(systemPrompt, userPrompt, {
                model:       htmlModel,
                temperature: 0.6,   // lower = more consistent code output
                max_tokens:  8192,
            });
            html = extractHTML(raw);
            validateHTML(html, scene.id);
            break; // success
        } catch (err) {
            console.warn(`      ⚠️  Attempt ${attempt} failed: ${err.message.split('\n')[0]}`);
            if (attempt > config.pipeline.maxRetries || err.message.includes('timed out')) throw err;
            console.log(`      🔄 Retrying...`);
        }
    }

    await fs.writeFile(filePath, html, 'utf8');
    console.log(`   ✅ [${filename}] Saved (${(html.length / 1024).toFixed(1)}KB)`);
    return filePath;
}

/**
 * Derive a compact, fixed "visual contract" from the full scene list.
 * This is injected into every HTML generation call to ensure consistency
 * WITHOUT sending any full scene HTML (which would blow up the context window).
 *
 * The style guide is intentionally tiny: ~200 tokens max.
 */
function buildStyleGuide(scenes) {
    // Find the globally dominant background color (most common first palette color)
    const allBg = scenes.map(s => s.color_palette?.[0]).filter(Boolean);
    const bgColor = mode(allBg) || '#050510';

    // Find the dominant accent/highlight color (second palette entry)
    const allAccent = scenes.map(s => s.color_palette?.[1]).filter(Boolean);
    const accentColor = mode(allAccent) || '#4FC3F7';

    // Overall mood determines font personality
    const moods = scenes.map(s => s.animation_mood);
    const dominantMood = mode(moods) || 'gentle_fade';
    
    // Premium font stacks
    let fontFamily = 'system-ui, -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Helvetica Neue", sans-serif';
    if (dominantMood.includes('epic') || dominantMood.includes('dramatic')) {
        fontFamily = '"Montserrat", "Arial Black", Impact, system-ui, sans-serif';
    } else if (dominantMood.includes('editorial') || dominantMood.includes('academic') || dominantMood.includes('historic')) {
        fontFamily = '"Playfair Display", Georgia, "Times New Roman", serif';
    }

    return {
        bgColor,
        accentColor,
        fontFamily,
        dominantMood,
        totalScenes:    scenes.length,
        // A rich text description with modern CSS guidelines for the LLM
        description: [
            `Global background: ${bgColor}`,
            `Primary accent color: ${accentColor}`,
            `Font family for all scenes: ${fontFamily}`,
            `Overall video mood: ${dominantMood}`,
            `Layout constraints: 1920×1080 resolution, centered contents, zero-margin.`,
            `Text sizes: headers (82-96px, font-weight: 800+), subheaders (36-40px), body/labels (28-34px).`,
            `Visual Guidelines for High Aesthetic Quality:`,
            `  1. Backgrounds: Do NOT use flat colors. Use rich CSS radial/linear gradients, multi-stop backdrops, or organic glowing meshes (e.g. radial-gradient(circle at 20% 30%, rgba(79,195,247,0.15) 0%, transparent 60%)).`,
            `  2. Typography: Use letter-spacing (2px to 6px) for headers. Wrap critical words in <span> tags colored with primary accent/gradients to pop out. Always add subtle drop-shadows or text-glow matching the accent color for readability (e.g. text-shadow: 0 0 15px rgba(accent, 0.4)).`,
            `  3. Glassmorphism: Add premium card overlays using backdrop-filter blur (e.g. background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); backdrop-filter: blur(16px)).`,
            `  4. Organic Motions: Add slow-drifting background elements (particles, glowing SVG orbs, grid patterns) using CSS infinite keyframes or GSAP loops to ensure the scene never feels static.`,
            `  5. GSAP Animation: Use butter-smooth easing (e.g., cubic-bezier(0.25, 1, 0.5, 1) or GSAP power3.out, back.out). Stagger text/element entrances for a cinematic feel.`
        ].join('\n'),
    };
}

/** Return the most frequently occurring value in an array. */
function mode(arr) {
    if (!arr.length) return null;
    const freq = {};
    for (const v of arr) freq[v] = (freq[v] || 0) + 1;
    return Object.entries(freq).sort((a, b) => b[1] - a[1])[0][0];
}

/**
 * Build the user prompt for HTML generation from a scene object.
 */
function buildHTMLPrompt(scene, exampleHTML, styleGuide) {
    const palette  = scene.color_palette.join(', ');
    const elements = scene.key_elements.length > 0
        ? scene.key_elements.join(', ')
        : 'animated background, title text';

    // The style guide block is small (~200 tokens) but guarantees visual consistency.
    // We deliberately do NOT pass any previous scene's full HTML here — that would
    // waste context on a local model and degrade output quality for the current scene.
    const styleGuideBlock = styleGuide ? `
GLOBAL STYLE GUIDE (apply to ALL scenes for visual consistency across the video):
${styleGuide.description}
` : '';

    return `Create a complete HTML animation for this YouTube video scene:
${styleGuideBlock}
SCENE DETAILS:
  Title: ${scene.title}
  Duration: ${scene.duration_seconds} seconds
  Mood: ${scene.animation_mood}
  Position: scene ${scene.id} of the video
  
SCENE COLOR PALETTE (scene-specific, use these as primary colors):
  ${palette}
  
KEY VISUAL ELEMENTS TO INCLUDE:
  ${elements}
  
WHAT TO ANIMATE:
  ${scene.visual_brief}

NARRATION TEXT (display relevant parts as on-screen text if appropriate):
  "${scene.narration}"

REFERENCE EXAMPLE (match this quality and structure):
${exampleHTML}

Now create the HTML for THIS scene. Output ONLY the HTML, starting with <!DOCTYPE html>.`;
}

/**
 * Extract the HTML block from raw LLM output (strips fences if present).
 */
function extractHTML(raw) {
    // Strip markdown fences
    let html = raw.replace(/^```html\s*/i, '').replace(/```\s*$/i, '').trim();

    // Ensure it starts with DOCTYPE
    const doctypeIdx = html.toLowerCase().indexOf('<!doctype html>');
    if (doctypeIdx > 0) html = html.slice(doctypeIdx);

    return html;
}

/**
 * Basic validation: checks the HTML has required elements.
 */
function validateHTML(html, sceneId) {
    const lc = html.toLowerCase();
    if (!lc.includes('<!doctype html>')) throw new Error(`${sceneId}: Missing DOCTYPE`);
    if (!lc.includes('<body'))           throw new Error(`${sceneId}: Missing <body>`);
    if (!lc.includes('<style'))          throw new Error(`${sceneId}: Missing <style> block`);

    // Check for forbidden external resources
    const forbidden = [
        /url\(['"]?https?:\/\//i,
        /<img\s+src\s*=\s*['"]https?:/i,
        /<link\s[^>]*href\s*=\s*['"]https?:/i,
    ];
    for (const pattern of forbidden) {
        if (pattern.test(html)) {
            throw new Error(`${sceneId}: Contains forbidden external asset URL — retrying for self-contained output`);
        }
    }

    // Check script tags. Allow only config.templates.allowedScripts.
    const scriptMatches = html.match(/<script\s+[^>]*src\s*=\s*['"]([^'"]+)['"]/gi) || [];
    const allowed = config.templates?.allowedScripts || [];
    for (const scriptTag of scriptMatches) {
        const srcMatch = scriptTag.match(/src\s*=\s*['"]([^'"]+)['"]/i);
        if (srcMatch && srcMatch[1]) {
            const src = srcMatch[1];
            if (!allowed.includes(src)) {
                throw new Error(`${sceneId}: Script src "${src}" is not in the allowed templates list — retrying.`);
            }
        }
    }
}

/**
 * Run an array of tasks with a max concurrency limit.
 * Returns Promise.allSettled-style results.
 */
async function runWithConcurrency(items, limit, fn) {
    const results = [];
    let idx = 0;

    async function worker() {
        while (idx < items.length) {
            const current = idx++;
            const item = items[current];
            try {
                results[current] = {
                    status:  'fulfilled',
                    value:   await fn(item, current),
                    sceneId: item.id,
                };
            } catch (err) {
                results[current] = {
                    status:  'rejected',
                    reason:  err,
                    sceneId: item.id,
                };
            }
        }
    }

    const workers = Array.from({ length: Math.min(limit, items.length) }, worker);
    await Promise.all(workers);
    return results;
}

module.exports = { generateAllSceneHTMLs, generateOneSceneHTML };
