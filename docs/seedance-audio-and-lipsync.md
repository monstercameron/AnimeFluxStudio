# Seedance 2.0 / 2.5 — Audio, Lip-Sync & Post-Mux Pipeline Notes

> **Model Clarification:** ByteDance's video model is **Seedance (2.0 / 2.5)**. ByteDance's image model is **Seedream (4.5 / 5.0+)**.

---

## 1. Does Seedance Keep or Edit Sent Audio?
- **It ALWAYS re-synthesizes / edits the audio** — it does **not** pass audio through bit-for-bit.
- Because Seedance 2.0 and 2.5 run **joint audio-video generation** in a shared latent space (`generate_audio: true`), any audio you provide (whether embedded in `video_urls` or passed via `audio_urls` / `@Audio1`) acts as a **timing, phonetic cadence, and voice-timbre guide**.
- During heavy action, wide camera moves, or loud environments, Seedance frequently layers its own foley/ambience on top or subtly alters vocal clarity.

---

## 2. Does Seedance Lip-Sync?
- **Yes — natively!** Phonetic cadence from your reference audio + exact spoken dialogue in `"double quotes"` drives character mouth animation directly during frame generation.

### Rules for Tight, Accurate Lip-Sync
1. **Mux dry dialogue into the driving video container (`guide.mp4`)**:
   - Creators consistently get tighter temporal lock and fewer hallucinated words when dialogue is embedded inside a reference MP4 (`video_urls`) rather than passed only as a loose `audio_urls` file.
   - *(Even for audio-only tests, wrapping audio in a 24fps black-screen MP4 via FFmpeg forces timeline alignment.)*
2. **Send DRY dialogue only (zero music / zero SFX)**:
   - Strip BGM and heavy sword/explosion SFX before sending to Seedance so background noise doesn't corrupt mouth phonemes.
3. **Quote the exact spoken words and bind the speaker**:
   - Example: `[2.0-5.0s] Medium close-up, locked camera. @Image1 (Kuro) speaks in a low stoic voice: "Your blade is already too slow."`
4. **Match clip length & framing**:
   - Keep dialogue segments in **5–15s** chunks matching the audio stem length.
   - Use closer framing (`Bust Dialogue`, `Over-the-Shoulder`, `Dutch Tension`, `Eye-Strip ECU`) on speaking beats; wide shots degrade lip-sync accuracy.

---

## 3. Recommended "Anime Bones" Master Audio Pipeline (Best of Both Worlds)
1. **Step 1 — Dry Dialogue Stem**: Generate character lines in **Voice & Audio** (ElevenLabs, local Kokoro/XTTS/Fish, or offline SAPI).
2. **Step 2 — Mux Dry Dialogue into `guide.mp4`**: Combine the 3D layout render + dry dialogue stem (no BGM/SFX) and send to Seedance 2.5 R2V with `"quoted dialogue"` in the prompt → **frame-accurate native anime lip-sync**.
3. **Step 3 — Post-Paint Master Mux (FFmpeg)**: Strip Seedance's re-synthesized audio from the painted video and mux back our **pristine master audio mix** (lossless ElevenLabs/local dialogue + crisp SFX + Music BGM):
   ```bash
   ffmpeg -i seedance_painted.mp4 -i master_mix.wav -c:v copy -c:a aac -b:a 192k -map 0:v:0 -map 1:a:0 -shortest final_master.mp4
   ```
