/**
 * lib/scriptWriter.js — Stage 1 of the pipeline.
 * Calls the local LLM to generate a structured JSON video script from a topic.
 */
const fs = require('fs-extra');
const path = require('path');
const { callJSON } = require('./llm');
const config = require('../config');

const SYSTEM_PROMPT_PATH = path.join(__dirname, '../templates/system-script.txt');

/**
 * Generate a video script from a topic using the local LLM.
 *
 * @param {object} opts
 * @param {string} opts.topic               — e.g. "The Solar System for kids"
 * @param {number} opts.targetDurationMins  — target video length in minutes (default: 3)
 * @param {string} opts.style               — "educational" | "cinematic" | "documentary" (default: educational)
 * @param {string} opts.audience            — "kids" | "teens" | "adults" (default: kids)
 * @returns {object} script — { title, topic, scenes: [...] }
 */
async function generateScript({ topic, targetDurationMins = 3, style = 'educational', audience = 'kids' }) {
    console.log(`\n📝 [Script Writer] Generating script for: "${topic}"`);
    console.log(`   Duration: ~${targetDurationMins} min | Style: ${style} | Audience: ${audience}`);

    // How many scenes for the requested duration?
    // Each scene ~8-12s → use 10s average
    const avgSceneSecs = 10;
    const sceneCount = Math.max(3, Math.round((targetDurationMins * 60) / avgSceneSecs));

    const systemPrompt = await fs.readFile(SYSTEM_PROMPT_PATH, 'utf8');

    const userPrompt = `Create a ${sceneCount}-scene script for a YouTube video with the following details:

Topic: ${topic}
Target audience: ${audience}
Video style: ${style}
Approximate total duration: ${targetDurationMins} minutes (${targetDurationMins * 60} seconds)

Requirements:
- Scene 1 must be an intro (title reveal, ~8 seconds)
- Scene ${sceneCount} must be an outro with call-to-action (~8 seconds)
- Middle scenes each focus on one clear concept or fact
- Distribute duration evenly across scenes to fill ${targetDurationMins * 60} seconds total
- Make the narration engaging and natural-sounding

Output ONLY the JSON array of ${sceneCount} scene objects. No other text.`;

    let scenes;
    for (let attempt = 1; attempt <= config.pipeline.maxRetries + 1; attempt++) {
        try {
            scenes = await callJSON(systemPrompt, userPrompt, {
                temperature: 0.8,
                max_tokens: 8192,
            });
            // Validate it's an array
            if (!Array.isArray(scenes)) {
                if (scenes.scenes) scenes = scenes.scenes; // handle {scenes:[...]} wrapper
                else throw new Error('Response was not a JSON array');
            }
            break; // success
        } catch (err) {
            console.warn(`   ⚠️  Attempt ${attempt} failed: ${err.message}`);
            if (attempt > config.pipeline.maxRetries || err.message.includes('timed out')) throw err;
            console.log(`   🔄 Retrying...`);
        }
    }

    // Normalize and validate scene objects
    scenes = scenes.map((scene, i) => ({
        id:               scene.id              || `scene_${String(i + 1).padStart(2, '0')}`,
        title:            scene.title           || `Scene ${i + 1}`,
        duration_seconds: scene.duration_seconds || config.video.defaultSceneDurationSeconds,
        narration:        scene.narration        || '',
        visual_brief:     scene.visual_brief     || scene.visual_description || '',
        color_palette:    scene.color_palette    || ['#050510', '#4FC3F7', '#FFD700'],
        key_elements:     scene.key_elements     || [],
        animation_mood:   scene.animation_mood   || 'gentle_fade',
    }));

    const totalDuration = scenes.reduce((sum, s) => sum + s.duration_seconds, 0);
    console.log(`   ✅ Generated ${scenes.length} scenes (total: ${totalDuration}s)`);
    scenes.forEach((s, i) => console.log(`      ${i + 1}. [${s.duration_seconds}s] ${s.title}`));

    return {
        topic,
        title: scenes[0]?.title || topic,
        style,
        audience,
        totalDuration,
        generatedAt: new Date().toISOString(),
        scenes,
    };
}

module.exports = { generateScript };
