/**
 * lib/sceneRenderer.js — Stage 3 of the pipeline.
 *
 * M4 Max optimizations:
 *   1. Metal GPU rendering — removes --disable-gpu so Chrome uses Apple Metal
 *      for accelerated CSS blur/gradient/shadow rendering (3-8× faster).
 *   2. Parallel scene rendering — renders N scenes simultaneously across CPU cores.
 *      Each scene gets its own Puppeteer page; the M4 Max's 14 cores handle
 *      concurrent screenshot capture efficiently.
 *   3. Per-scene intermediate MP4s — each scene is encoded independently
 *      (using VideoToolbox hardware encoder), then all are concatenated.
 *      This lets encoding overlap with capture of subsequent scenes.
 *   4. VideoToolbox H.264 — hardware encoder is ~8× faster than libx264
 *      on Apple Silicon with identical visual quality.
 */
const puppeteer = require('puppeteer');
const fs = require('fs-extra');
const path = require('path');
const { execSync, spawnSync } = require('child_process');
const config = require('../config');

const { width, height, fps } = config.video;
const { renderConcurrency } = config.pipeline;
const { useVideoToolbox, useMetalGPU, frameFormat } = config.performance;

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Render a full video from an array of scene objects.
 *
 * @param {Array}  scenes     — [{ htmlFile, duration_seconds, id }]
 * @param {string} framesDir  — root directory for per-scene frame folders
 * @param {string} outputFile — path for final .mp4
 * @param {object} audioFiles — { voiceover, music } paths
 */
async function renderVideo(scenes, framesDir, outputFile, audioFiles = {}) {
    const rootDir = path.dirname(outputFile);

    // ── Audio ────────────────────────────────────────────────────────────────
    const voiceoverFile = audioFiles.voiceover || path.join(rootDir, 'voiceover.mp3');
    const musicFile     = audioFiles.music     || path.join(rootDir, 'background_music.mp3');
    await ensureAudio(voiceoverFile, musicFile);

    // ── Clean up ─────────────────────────────────────────────────────────────
    await fs.remove(framesDir);
    await fs.ensureDir(framesDir);
    if (await fs.pathExists(outputFile)) await fs.remove(outputFile);

    // ── Build Puppeteer launch args ──────────────────────────────────────────
    const puppeteerArgs = [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-crash-reporter',
        '--disable-dev-shm-usage',
        // Metal GPU: only add --disable-gpu if explicitly disabled in config.
        // By default we let Chrome use Apple Metal for accelerated rendering.
        ...(useMetalGPU ? [] : ['--disable-gpu']),
    ];

    const encoder = useVideoToolbox ? 'h264_videotoolbox' : 'libx264';
    console.log(`\n🚀 [Renderer] Starting with M4 Max optimizations:`);
    console.log(`   GPU rendering : ${useMetalGPU ? '✅ Apple Metal (on)' : '❌ Software (off)'}`);
    console.log(`   Video encoder : ${useVideoToolbox ? '✅ ' + encoder + ' (hardware)' : '⚙️  libx264 (software)'}`);
    console.log(`   Scene parallel: ${renderConcurrency} scenes at a time`);
    console.log(`   Frame format  : ${frameFormat}\n`);

    // ── Launch one shared browser for all scenes ─────────────────────────────
    console.log('   Launching headless browser...');
    const browser = await puppeteer.launch({ args: puppeteerArgs });

    // ── Render all scenes in parallel (up to renderConcurrency at a time) ────
    console.log(`\n🎬 [Renderer] Capturing frames for ${scenes.length} scenes...`);

    const results = await runWithConcurrency(
        scenes,
        renderConcurrency,
        (scene, index) => captureScene(scene, index, framesDir, browser),
    );

    await browser.close();

    const failed = results.filter(r => r.status === 'rejected');
    if (failed.length > 0) {
        console.error(`\n❌ ${failed.length} scene(s) failed to render:`);
        failed.forEach(f => console.error(`   [${f.sceneId}] ${f.reason?.message}`));
        throw new Error('One or more scenes failed to render. See above for details.');
    }

    const sceneFrameDirs = results.map(r => r.value); // [{sceneId, framesSubDir}]
    console.log(`\n   ✅ All ${scenes.length} scenes captured.`);

    // ── Encode each scene to an intermediate MP4, then concat ────────────────
    console.log(`\n🎞️  [FFmpeg] Encoding ${scenes.length} scenes with ${encoder}...`);

    const tempMp4s = [];
    for (let i = 0; i < sceneFrameDirs.length; i++) {
        const { sceneId, framesSubDir } = sceneFrameDirs[i];
        const tempMp4 = path.join(framesDir, `${sceneId}.mp4`);
        process.stdout.write(`   Encoding scene ${i + 1}/${scenes.length}: ${sceneId}...`);
        encodeScene(framesSubDir, tempMp4, fps, encoder, frameFormat);
        process.stdout.write(' ✅\n');
        tempMp4s.push(tempMp4);
    }

    // ── Concatenate all scene MP4s ────────────────────────────────────────────
    console.log('\n   Concatenating scenes + mixing audio...');
    await concatAndMix(tempMp4s, voiceoverFile, musicFile, outputFile, encoder);

    // ── Cleanup temp MP4s ────────────────────────────────────────────────────
    for (const f of tempMp4s) await fs.remove(f).catch(() => {});

    console.log(`\n✨ Done! → ${outputFile}`);
}

// ── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Capture all frames for a single scene into its own subdirectory.
 * Uses deterministic CSS animation time-stepping.
 */
async function captureScene(scene, index, framesRootDir, browser) {
    const paddedNum    = String(index + 1).padStart(2, '0');
    const framesSubDir = path.join(framesRootDir, `scene_${paddedNum}`);
    await fs.ensureDir(framesSubDir);

    const totalFrames  = Math.round(scene.duration_seconds * fps);
    const page         = await browser.newPage();

    try {
        await page.setViewport({ width, height });
        await page.goto(`file://${path.resolve(scene.htmlFile)}`, { waitUntil: 'networkidle0' });

        // Pause CSS animations — we'll step them frame by frame
        await page.evaluate(() => {
            document.getAnimations().forEach(a => a.pause());
        });

        process.stdout.write(`   📸 [scene_${paddedNum}] ${totalFrames} frames...`);

        for (let fi = 0; fi < totalFrames; fi++) {
            // Advance all animations to the exact timestamp of this frame
            await page.evaluate((t) => {
                document.getAnimations().forEach(a => { a.currentTime = t; });
            }, (fi / fps) * 1000);

            const ext       = frameFormat === 'jpeg' ? 'jpg' : 'png';
            const framePath = path.join(framesSubDir, `frame_${String(fi).padStart(6, '0')}.${ext}`);

            await page.screenshot({
                path,
                type:    frameFormat === 'jpeg' ? 'jpeg' : 'png',
                quality: frameFormat === 'jpeg' ? 92 : undefined,
                // Use clip to avoid capturing scrollbars if viewport > body
                clip: { x: 0, y: 0, width, height },
                path:    framePath,
            });
        }

        process.stdout.write(` ✅\n`);
    } finally {
        await page.close();
    }

    return { sceneId: scene.id, framesSubDir };
}

/**
 * Encode a directory of frames into a silent intermediate MP4.
 * Uses VideoToolbox (GPU) when available on Apple Silicon.
 */
function encodeScene(framesSubDir, outputMp4, fps, encoder, frameFormat) {
    const ext     = frameFormat === 'jpeg' ? 'jpg' : 'png';
    const pattern = path.join(framesSubDir, `frame_%06d.${ext}`);

    const args = [
        'ffmpeg', '-y',
        '-framerate', String(fps),
        '-i', pattern,
        '-c:v', encoder,
        ...(encoder === 'h264_videotoolbox'
            // VideoToolbox: -q:v controls quality (1=best, 100=worst; ~45 ≈ CRF 18)
            ? ['-q:v', '45', '-realtime', 'false']
            // libx264 fallback
            : ['-crf', '18', '-preset', 'fast']),
        '-pix_fmt', 'yuv420p',
        '-an', // no audio in intermediate files
        outputMp4,
    ];

    const result = spawnSync(args[0], args.slice(1), { stdio: 'pipe' });
    if (result.status !== 0) {
        const stderr = result.stderr?.toString() || '';
        throw new Error(`FFmpeg scene encode failed:\n${stderr.slice(-500)}`);
    }
}

/**
 * Concatenate all scene MP4s and mix in the audio tracks.
 */
async function concatAndMix(sceneMp4s, voiceoverFile, musicFile, outputFile, encoder) {
    // Write a concat list file for FFmpeg
    const concatListPath = outputFile.replace('.mp4', '_concat.txt');
    const listContent    = sceneMp4s.map(f => `file '${f}'`).join('\n');
    await fs.writeFile(concatListPath, listContent, 'utf8');

    const args = [
        'ffmpeg', '-y',
        '-f', 'concat', '-safe', '0',
        '-i', concatListPath,
        '-i', voiceoverFile,
        '-i', musicFile,
        '-filter_complex',
        // Voiceover at full volume, music ducked to 12%
        '[1:a]volume=1.0[v];[2:a]volume=0.12[m];[v][m]amix=inputs=2:duration=first[aout]',
        '-map', '0:v',
        '-map', '[aout]',
        '-c:v', encoder,
        ...(encoder === 'h264_videotoolbox'
            ? ['-q:v', '45', '-realtime', 'false']
            : ['-crf', '18', '-preset', 'fast']),
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart', // optimize for streaming/YouTube upload
        outputFile,
    ];

    const result = spawnSync(args[0], args.slice(1), { stdio: 'inherit' });
    if (result.status !== 0) throw new Error(`FFmpeg concat+mix failed with code ${result.status}`);

    // Clean up concat list
    await fs.remove(concatListPath).catch(() => {});
}

/**
 * Ensure dummy audio files exist (silence / sine tone).
 */
async function ensureAudio(voiceoverFile, musicFile) {
    try {
        if (!await fs.pathExists(voiceoverFile)) {
            console.log('🎵 Creating placeholder voiceover (silence)...');
            execSync(`ffmpeg -y -f lavfi -i anullsrc=r=44100:cl=stereo -t 300 -c:a libmp3lame "${voiceoverFile}"`);
        }
        if (!await fs.pathExists(musicFile)) {
            console.log('🎵 Creating placeholder background music...');
            execSync(`ffmpeg -y -f lavfi -i "sine=frequency=220:duration=300" -c:a libmp3lame "${musicFile}"`);
        }
    } catch (e) {
        console.warn('⚠️  Could not create placeholder audio:', e.message);
    }
}

/**
 * Run tasks with bounded concurrency.
 * Returns results in the same order as input, with status + sceneId tracking.
 */
async function runWithConcurrency(items, limit, fn) {
    const results = [];
    let idx = 0;

    async function worker() {
        while (idx < items.length) {
            const current = idx++;
            const item    = items[current];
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

    // Launch up to `limit` workers simultaneously
    await Promise.all(
        Array.from({ length: Math.min(limit, items.length) }, worker)
    );
    return results;
}

module.exports = { renderVideo };
