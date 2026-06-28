const puppeteer = require('puppeteer');
const fs = require('fs-extra');
const { execSync } = require('child_process');
const path = require('path');

async function recordVideo() {
    const rootDir = __dirname;
    const framesDir = path.join(rootDir, 'frames');
    const videoFile = path.join(rootDir, 'output.mp4');
    const htmlFile = path.join(rootDir, 'index.html');
    const voiceoverFile = path.join(rootDir, 'voiceover.mp3');
    const musicFile = path.join(rootDir, 'background_music.mp3');

    // 1. Create dummy audio files if they don't exist
    try {
        if (!fs.existsSync(voiceoverFile)) {
            console.log('🎵 Creating dummy voiceover (silence)...');
            execSync(`ffmpeg -y -f lavfi -i anullsrc=r=44100:cl=stereo -t 10 -c:a libmp3lame "${voiceoverFile}"`);
        }
        if (!fs.existsSync(musicFile)) {
            console.log('🎵 Creating dummy background music (sine wave)...');
            execSync(`ffmpeg -y -f lavfi -i sine=frequency=440:duration=15 -c:a libmp3lame "${musicFile}"`);
        }
    } catch (e) {
        console.error('❌ Error creating dummy audio:', e.message);
    }

    // 2. Clean up
    await fs.remove(framesDir);
    await fs.ensureDir(framesDir);
    if (fs.existsSync(videoFile)) await fs.remove(videoFile);

    console.log('🚀 Launching Browser...');
    const browser = await puppeteer.launch({
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-crash-reporter',
            '--disable-dev-shm-usage',
            '--disable-gpu'
        ]
    });
    const page = await browser.newPage();
    // FIX: Upgraded from 720p → 1080p for YouTube-quality output
    await page.setViewport({ width: 1920, height: 1080 });
    // Wait until all local assets are loaded before capturing any frames
    await page.goto(`file://${htmlFile}`, { waitUntil: 'networkidle0' });

    // FIX: Pause all CSS animations immediately so we can step them deterministically.
    // This guarantees each frame is at the exact correct point in time,
    // eliminating the animation drift caused by wall-clock setTimeout.
    await page.evaluate(() => {
        document.getAnimations().forEach(a => a.pause());
    });

    // 3. Capture Frames using DETERMINISTIC time-stepping (FIX: no more setTimeout drift)
    const fps = 30;
    const durationSeconds = 10;
    const framesToCapture = fps * durationSeconds;

    console.log(`📸 Capturing ${framesToCapture} frames at ${fps}fps (1920×1080)...`);
    for (let i = 0; i < framesToCapture; i++) {
        // FIX: Advance ALL CSS animations to the mathematically exact timestamp for
        // this frame. This is fully deterministic — no wall-clock drift ever.
        const frameTimeMs = (i / fps) * 1000;
        await page.evaluate((timeMs) => {
            document.getAnimations().forEach(a => {
                a.currentTime = timeMs;
            });
        }, frameTimeMs);

        await page.screenshot({
            path: path.join(framesDir, `frame_${String(i).padStart(5, '0')}.png`),
            type: 'png'
        });
        if (i % 30 === 0) console.log(`   Progress: ${Math.round((i / framesToCapture) * 100)}%`);
    }

    await browser.close();
    console.log('✅ Frames captured.');

    // 4. Stitch with FFmpeg + Audio Mixing
    console.log('🎬 Encoding video with Audio Mixing...');
    try {
        const safeCmd = `ffmpeg -y -framerate ${fps} -i "${path.join(framesDir, 'frame_%05d.png')}" -i "${voiceoverFile}" -i "${musicFile}" -filter_complex "[1:a]volume=1.0[v]; [2:a]volume=0.15[m]; [v][m]amix=inputs=2:duration=first[aout]" -map 0:v -map "[aout]" -c:v libx264 -pix_fmt yuv420p -crf 18 "${videoFile}"`;
        execSync(safeCmd);
        console.log(`✨ Success! Video saved to: ${videoFile}`);
    } catch (err) {
        console.error('❌ FFmpeg error:', err.message);
    }
}

recordVideo();