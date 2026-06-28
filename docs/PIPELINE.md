# Pipeline Execution Logic

This document details the technical implementation of the media processing stage.

## Execution Steps

### Step 1: Initialization & Sanitization
The script first performs a "clean slate" operation:
- Deletes the `frames/` directory to remove stale images.
- Deletes any existing `output.mp4`.
- Ensures the `frames/` directory exists for new writes.

### Step 2: Audio Dependency Check
To prevent FFmpeg from crashing due to missing inputs, the script checks for:
- `voiceover.mp3`
- `background_music.mp3`

If missing, it uses `ffmpeg -f lavfi -i anullsrc` to generate silent/sine wave placeholders.

### Step 3: Headless Rendering (The "Capture" Phase)
Using Puppeteer, the pipeline executes a loop:
1.  Calculate total frames: $Frames = FPS \times Seconds$.
2.  For each frame:
    - Take a screenshot of the viewport.
    - Save as `frame_00000.png`, `frame_00001.png`, etc.
    - Use a small `setTimeout` delay to allow CSS animations to progress naturally.

### Step 4: The FFmpeg Assembly (The "Encoding" Phase)
This is the most critical command in the pipeline. It uses the `filter_complex` flag to perform multi-stream processing.

**The Command Structure:**
```bash
ffmpeg -y \
  -framerate 30 \
  -i "frames/frame_%05d.png" \
  -i "voiceover.mp4" \
  -i "background_music.mp3" \
  -filter_complex "[1:a]volume=1.0[v]; [2:a]volume=0.15[m]; [v][m]amix=inputs=2:duration=first[aout]" \
  -map 0:v -map "[aout]" \
  -c:v libx264 -pix_fmt yuv420p -crf 18 \
  "output.mp4"
```

#### Filter Breakdown:
- `[1:a]volume=1.0[v]`: Takes the second input (voiceover) and ensures it is at full volume, labeling it `[v]`.
- `[2:a]volume=0.15[m]`: Takes the third input (music) and lowers it to 15% volume, labeling it `[m]`.
- `[v][m]amix=inputs=2:duration=first[aout]`: Mixes streams `[v]` and `[m]` together. The `duration=first` parameter is vital; it tells FFmpeg to stop encoding as soon as the shortest stream (usually the voiceover) ends, preventing infinite music loops.
- `-map 0:v`: Tells FFmpeg to use the video from the first input (the images).
- `-map "[aout]"`: Tells FFmpeg to use our newly created mixed audio stream.

## Error Handling
The pipeline wraps the FFmpeg execution in a `try/catch` block. If FFmpeg fails (e.g., due to a corrupted frame or missing codec), the script catches the error and logs it to the console rather than crashing the entire Node.js process.
