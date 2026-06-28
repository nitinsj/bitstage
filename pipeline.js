#!/usr/bin/env node
/**
 * pipeline.js — End-to-end YouTube video creation pipeline.
 *
 * Usage:
 *   node pipeline.js "The Solar System for kids" [options]
 *
 * Options:
 *   --duration=<minutes>    Target video duration in minutes (default: 3)
 *   --style=<style>         Video style: educational | cinematic | documentary (default: educational)
 *   --audience=<audience>   Target audience: kids | teens | adults (default: kids)
 *   --render-only           Skip LLM generation, only render existing scenes/ HTML files
 *   --script-only           Only generate the script JSON, skip HTML + render
 *   --html-only             Only generate HTML from existing script.json, skip render
 *
 * Examples:
 *   node pipeline.js "The Solar System for kids" --duration=3
 *   node pipeline.js "How Volcanoes Work" --duration=5 --style=documentary --audience=teens
 *   node pipeline.js "anything" --render-only   # re-render without calling LLM again
 */

const fs = require('fs-extra');
const path = require('path');
const config = require('./config');
const { checkConnection } = require('./lib/llm');
const { generateScript } = require('./lib/scriptWriter');
const { generateAllSceneHTMLs } = require('./lib/htmlGenerator');
const { renderVideo } = require('./lib/sceneRenderer');

// ── Parse CLI arguments ──────────────────────────────────────────────────────
function parseArgs() {
    const args = process.argv.slice(2);
    const opts = {
        topic:        null,
        project:      null, // project name / subfolder override
        duration:     3,
        style:        'educational',
        audience:     'kids',
        renderOnly:   false,
        scriptOnly:   false,
        htmlOnly:     false,
        scene:        null, // specific scene index or id to generate/process
    };

    for (const arg of args) {
        if (arg.startsWith('--duration='))      opts.duration   = parseFloat(arg.split('=')[1]);
        else if (arg.startsWith('--style='))    opts.style      = arg.split('=')[1];
        else if (arg.startsWith('--audience=')) opts.audience   = arg.split('=')[1];
        else if (arg.startsWith('--project='))  opts.project    = arg.split('=')[1];
        else if (arg.startsWith('--scene='))    opts.scene      = arg.split('=')[1];
        else if (arg === '--render-only')       opts.renderOnly = true;
        else if (arg === '--script-only')       opts.scriptOnly = true;
        else if (arg === '--html-only')         opts.htmlOnly   = true;
        else if (!arg.startsWith('--'))         opts.topic      = arg;
    }

    return opts;
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function run() {
    const opts = parseArgs();

    console.log('╔════════════════════════════════════════════╗');
    console.log('║   HTML-to-Video Pipeline  (Local LLM)      ║');
    console.log('╚════════════════════════════════════════════╝\n');


    // ── Validate mode ────────────────────────────────────────────────────────
    if (!opts.topic && !opts.renderOnly && !opts.htmlOnly && !opts.project) {
        console.error('❌  Usage: node pipeline.js "Your video topic" [--project=slug] [--duration=3] [--style=educational]\n');
        console.error('    Examples:');
        console.error('      node pipeline.js "The Solar System for kids" --duration=3');
        console.error('      node pipeline.js "How Volcanoes Work" --duration=5 --audience=teens');
        console.error('      node pipeline.js --project=solar_system_for_kids --render-only   (re-render existing scenes)');
        process.exit(1);
    }

    const startTime = Date.now();

    // ── Resolve Project Name / Directory slug ────────────────────────────────
    let projectSlug = opts.project;
    if (!projectSlug && opts.topic) {
        // Derive clean slug from topic: e.g. "The Solar System!" -> "solar_system"
        projectSlug = opts.topic
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '');
    }
    if (!projectSlug) {
        console.error('❌  Could not resolve a project identifier. Provide a topic or specify --project=<name>');
        process.exit(1);
    }

    const projectDir = path.join(__dirname, 'projects', projectSlug);
    const scenesDir  = path.join(projectDir, config.pipeline.scenesDir);
    const framesDir  = path.join(projectDir, config.pipeline.framesDir);
    const scriptFile = path.join(scenesDir, 'script.json');
    const outputFile = path.join(projectDir, config.pipeline.outputFile);

    console.log(`📂  Project Directory: ${projectDir}\n`);

    await fs.ensureDir(scenesDir);

    // ──────────────────────────────────────────────────────────────────────────
    // STAGE 1: Script Generation
    // ──────────────────────────────────────────────────────────────────────────
    let script;

    if (opts.renderOnly || opts.htmlOnly) {
        // Load existing script
        if (!await fs.pathExists(scriptFile)) {
            console.error(`❌  No script.json found at ${scriptFile}`);
            console.error('    Run without --render-only/--html-only first to generate the script.');
            process.exit(1);
        }
        script = await fs.readJSON(scriptFile);
        console.log(`📋 Loaded existing script: "${script.topic}" (${script.scenes.length} scenes)`);
    } else {
        // Check LM Studio is reachable before starting
        console.log(`🔌 Checking LM Studio connection at ${config.lmStudio.host}...`);
        const conn = await checkConnection();
        if (!conn.ok) {
            console.error(`\n❌  Cannot reach LM Studio: ${conn.error}`);
            console.error('    → Open LM Studio → Local Server tab → Start Server');
            console.error(`    → Make sure a model is loaded\n`);
            process.exit(1);
        }

        if (conn.fallback) {
            console.log(`   ✅ Connected! Available models: ${conn.models.join(', ')}\n`);
        } else {
            if (conn.models.length === 0) {
                console.log(`ℹ️  No models are currently loaded in LM Studio. Letting LM Studio auto-load the configured model: "${config.lmStudio.model}"\n`);
            } else {
                console.log(`   ✅ Connected! Loaded model(s): ${conn.models.join(', ')}\n`);

                const configuredModel = config.lmStudio.model;
                if (!conn.models.includes(configuredModel)) {
                    const fallbackModel = conn.models[0];
                    console.log(`⚠️  Configured model "${configuredModel}" is not currently loaded in LM Studio.`);
                    console.log(`👉  Automatically falling back to the loaded model: "${fallbackModel}" to prevent reloading.\n`);
                    config.lmStudio.model = fallbackModel;
                }

                if (config.lmStudio.htmlModel && !conn.models.includes(config.lmStudio.htmlModel)) {
                    console.log(`⚠️  Configured htmlModel "${config.lmStudio.htmlModel}" is not loaded. Falling back to "${config.lmStudio.model}".\n`);
                    config.lmStudio.htmlModel = config.lmStudio.model;
                }
            }
        }

        // Generate or reuse script
        if (await fs.pathExists(scriptFile) && !opts.scriptOnly) {
            const existing = await fs.readJSON(scriptFile);
            if (existing.topic === opts.topic) {
                console.log(`📋 Reusing existing script for "${opts.topic}" (delete scenes/script.json to regenerate)`);
                script = existing;
            }
        }

        if (!script) {
            script = await generateScript({
                topic:              opts.topic,
                targetDurationMins: opts.duration,
                style:              opts.style,
                audience:           opts.audience,
            });
            await fs.writeJSON(scriptFile, script, { spaces: 2 });
            console.log(`\n   💾 Script saved → ${scriptFile}`);
        }
    }

    if (opts.scriptOnly) {
        console.log('\n✅ Script generation complete. Exiting (--script-only mode).');
        return;
    }

    // ──────────────────────────────────────────────────────────────────────────
    // STAGE 2: HTML Generation
    // ──────────────────────────────────────────────────────────────────────────
    if (!opts.renderOnly) {
        // Ensure all scenes have originalIndex set for correct file name output
        script.scenes = script.scenes.map((scene, i) => ({
            ...scene,
            originalIndex: i
        }));

        let scenesToGenerate = script.scenes;
        if (opts.scene) {
            const query = opts.scene.trim();
            const cleanQuery = query.toLowerCase().replace(/^scene_/, '');
            scenesToGenerate = script.scenes.filter((s, idx) => {
                const oneBasedIdx = String(idx + 1);
                const paddedIdx = oneBasedIdx.padStart(2, '0');
                const cleanId = s.id.toLowerCase().replace(/^scene_/, '');
                
                return cleanId === cleanQuery ||
                       oneBasedIdx === cleanQuery ||
                       paddedIdx === cleanQuery;
            });

            if (scenesToGenerate.length === 0) {
                console.error(`\n❌  Could not find scene matching "${opts.scene}" in script.json.`);
                console.error(`    Available scenes: ${script.scenes.map(s => s.id).join(', ')}`);
                process.exit(1);
            }
            console.log(`🎯  Targeting single scene HTML generation: ${scenesToGenerate.map(s => s.id).join(', ')}`);

            // Force overwrite by deleting the existing HTML files for the targeted scenes
            for (const scene of scenesToGenerate) {
                const paddedNum = String(scene.originalIndex + 1).padStart(2, '0');
                const htmlFile = path.join(scenesDir, `scene_${paddedNum}.html`);
                if (await fs.pathExists(htmlFile)) {
                    console.log(`   🗑️  Removing existing HTML for regeneration: ${htmlFile}`);
                    await fs.remove(htmlFile);
                }
            }
        }

        const htmlFiles = await generateAllSceneHTMLs(scenesToGenerate, scenesDir);

        // Save narration texts for TTS
        for (const scene of scenesToGenerate) {
            if (scene.narration) {
                const narrationFile = path.join(scenesDir, `${scene.id}_narration.txt`);
                await fs.writeFile(narrationFile, scene.narration, 'utf8');
            }
        }
        console.log(`\n   💾 Narration scripts saved to ${scenesDir}/ (ready for TTS)`);
    }

    if (opts.htmlOnly) {
        console.log('\n✅ HTML generation complete. Exiting (--html-only mode).');
        return;
    }

    // ──────────────────────────────────────────────────────────────────────────
    // STAGE 3: Render
    // ──────────────────────────────────────────────────────────────────────────

    // Collect scene HTML files in order; auto-regenerate any that are missing.
    // htmlGenerator already skips files that exist, so this only calls the LLM
    // for the scenes that failed on the previous run — no wasted work.
    const sceneFiles = [];
    const missingScenes = [];

    for (let i = 0; i < script.scenes.length; i++) {
        const scene     = script.scenes[i];
        const paddedNum = String(i + 1).padStart(2, '0');
        const htmlFile  = path.join(scenesDir, `scene_${paddedNum}.html`);
        if (!await fs.pathExists(htmlFile)) {
            missingScenes.push(scene);
        }
        sceneFiles.push({ ...scene, htmlFile });
    }

    // Auto-heal: regenerate only the missing scenes
    if (missingScenes.length > 0) {
        if (opts.renderOnly) {
            console.error(`\n❌  ${missingScenes.length} scene HTML file(s) are missing and --render-only is set.`);
            console.error(`    Missing: ${missingScenes.map(s => s.id).join(', ')}`);
            console.error('    Remove --render-only to let the pipeline regenerate them.\n');
            process.exit(1);
        }
        console.log(`\n🔁 Auto-regenerating ${missingScenes.length} missing scene(s): ${missingScenes.map(s => s.id).join(', ')}`);
        await generateAllSceneHTMLs(missingScenes, scenesDir);

        // Check again — if still missing after retry, abort with clear message
        const stillMissing = [];
        for (const scene of missingScenes) {
            const i = script.scenes.indexOf(scene);
            const htmlFile = path.join(scenesDir, `scene_${String(i + 1).padStart(2, '0')}.html`);
            if (!await fs.pathExists(htmlFile)) stillMissing.push(scene.id);
        }
        if (stillMissing.length > 0) {
            console.error(`\n❌  Could not generate: ${stillMissing.join(', ')}`);
            console.error('    Try running with LM_TIMEOUT_MS=240000 for slower models:');
            console.error('    LM_TIMEOUT_MS=240000 node pipeline.js ... --render-only\n');
            process.exit(1);
        }
    }

    await renderVideo(sceneFiles, framesDir, outputFile);

    // ──────────────────────────────────────────────────────────────────────────
    // Done
    // ──────────────────────────────────────────────────────────────────────────
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

    console.log('\n╔════════════════════════════════════════════╗');
    console.log(`║  ✅ Pipeline complete in ${elapsed}s`.padEnd(44) + '║');
    console.log('╠════════════════════════════════════════════╣');
    console.log(`║  📹 Video:    ${outputFile}`.padEnd(44) + '║');
    console.log(`║  📝 Script:   ${scriptFile}`.padEnd(44) + '║');
    console.log(`║  🎨 Scenes:   ${scenesDir}/scene_XX.html`.padEnd(44) + '║');
    console.log(`║  🎙️  Narration: ${scenesDir}/scene_XX_narration.txt`.padEnd(44) + '║');
    console.log('╚════════════════════════════════════════════╝\n');
}

run().catch(err => {
    console.error('\n❌ Pipeline failed:', err.message);
    if (process.env.DEBUG) console.error(err.stack);
    process.exit(1);
});
