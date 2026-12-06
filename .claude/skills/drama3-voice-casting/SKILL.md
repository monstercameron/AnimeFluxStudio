---
name: drama3-voice-casting
description: Cast, audition, and permanently lock custom character voices using local GPU Fish Audio Drama 3 zero-shot voice cloning (--task clon --voice-ref) so every line a character speaks stays consistent in timbre across all emotions.
---

# Fish Audio Drama 3 — Character Voice Casting & Locking

Use this workflow whenever you are casting a new character or upgrading a cast member's voice to a **locked, consistent local GPU voice** in Anime Studio ($0.00/line, 44.1 kHz, full inline emotion tags).

## Why Lock a Voice Anchor?
Running Fish Audio Drama 3 with only a `--seed` lets the timbre drift across different line lengths and emotional prompts. Locking a **5–10 second Voice Anchor WAV + its exact transcript** forces `audiocpp_cli.exe` into native zero-shot cloning mode (`--task clon --voice-ref <anchor.wav> --request-option "reference_text=..."`) on **every** future line for that character.

## Step-by-Step Casting Process (MCP)

### 1. Check Engine Readiness
Call `voice_service_status` and confirm `fishDrama3.ready === true`.

### 2. Audition Candidate Voices (or Reuse a Great Existing Take)
- **Option A — Generate fresh auditions:**
  Call `audition_drama3_voice` with a clear, 1–2 sentence neutral-to-dramatic sample line (5–10 seconds spoken) and try 1–3 seeds if needed:
  ```json
  {
    "characterId": "kuro",
    "text": "Ten years in the rain, and you still stand in my way. Draw your blade, brother.",
    "seed": 101
  }
  ```
  The clip is saved under `assets/voices/auditions/`.
- **Option B — Promote an existing great line:**
  Call `list_audio_tracks` to find an existing `audioTrackId` whose voice performance you already love.

### 3. Lock the Character's Voice Anchor
Call `lock_character_voice_anchor`:
```json
{
  "characterId": "kuro",
  "voiceName": "Kuro — Locked Raspy Ronin",
  "sourcePath": "assets/voices/auditions/kuro_seed-101_....wav",
  "referenceText": "Ten years in the rain, and you still stand in my way. Draw your blade, brother."
}
```
*(Or pass `audioTrackId` instead of `sourcePath`; `referenceText` is auto-filled from the track's script text if omitted.)*

What this does automatically:
- Saves a clean 44.1 kHz WAV anchor at `assets/voices/<characterId>_anchor.wav`.
- Stores `reference_audio_path` and `reference_text` in normalized SQLite `character_voices`.
- Sets the character's provider to `fish-drama3` (`voiceId: "anchor:<characterId>"`).

### 4. Generate Emotional Dialogue Lines (Locked Timbre!)
Now call `generate_voice_line` normally — the server **automatically detects** the character's locked anchor and runs native `--task clon --voice-ref`!
Direct performance using inline Fish Audio emotion tags in `text`:
- `(whispering)`, `(shouting)`, `(angry)`, `(calm)`, `(sighing)`, `(laughing)`, `(panting)`, `(nervous)`, `(sad)`

Example:
```json
{
  "shotId": "samurai-duel-60s",
  "characterId": "kuro",
  "text": "(whispering) You never should have come back here... (shouting) Then stop me!",
  "startTime": 42.6
}
```

### 5. Recast / Unlock (Optional)
If you want to recast a character later, call `clear_character_voice_anchor` with `{ "characterId": "..." }` or lock a new anchor directly (which overwrites the previous anchor cleanly).

## UI Equivalent
Users can do this exact same flow in the **Voices** page → select a character → **Custom voice (Local GPU)** tab:
- **Randomize & Audition** / **Audition Seed** → listen → **Lock as Character's Voice Anchor**
- Or upload any 5–10s clean WAV/MP3 recording + transcript → **Lock as Character's Voice Anchor**
