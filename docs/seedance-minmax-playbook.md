# Seedance 2.0 / 2.5 — Min/Max Production Playbook (Anime Bones)

---

## 1. Cost Min/Max (Save ~70–85% on Renders)
- **Always Draft First (Seedance 2.5):** Iterate at **`480p`** (~$0.135–$0.22/s) on `bytedance/seedance-2.5/us/reference-to-video` until blocking, camera cuts, faces, and lip-sync lock in. Promote **only** winning takes (`draft_id`) to **10-bit 1080p or 4K** via `bytedance/seedance-2.5/us/draft/complete` — identical motion, zero re-rolling.
- **Flash for Blocking, US/Standard for Hero Cuts:** Test choreography and timing on `bytedance/seedance-2.5/flash/reference-to-video`, then switch to `bytedance/seedance-2.5/us/reference-to-video` for dense multi-character sakuga clashes.

---

## 2. Eliminate 3D CGI Bleed (Dual-Video Conditioning)
- Pass **`guide.mp4` (`@Video1`) + `depth.mp4` (`@Video2`)** together in `video_urls` with explicit non-overlapping instructions:
  > *"Extract ONLY body mechanics, silhouette timing, and camera trajectory from `@Video1` — completely discard `@Video1`'s 3D proxy shading and flat stage. Use `@Video2` depth to lock 3D spatial parallax and foreground/background separation."*
- **Palette-match the 3D dummy** to the character sheet's exact 5-swatch palette so Seedance never fights conflicting colors.
- **Input Encoding Spec:** Export driving videos at **720p, 24 FPS, H.264 MP4, ≤50 MB** (Seedance's native grid). For **15fps punchy anime action**, step/hold frames inside the 24fps container so pose holds stay crisp instead of smoothing into floaty CGI.

---

## 3. Zero Identity Drift (Multi-Character Clashes)
- **Strict `@` Tag Authority:** Assign one clear, non-overlapping role to every asset (`@Image1` = Kuro face/outfit, `@Image2` = Shiro face/outfit, `@Image3` = Environment lighting/weather). Never leave a tag unreferenced.
- **Turnarounds Beat Portraits:** Use a flat-lit 4-view Settei turnaround (Front / 3-4 / Side / Back + expressions) so Seedance has ground truth for back hair and cloaks during 360° `Sakuga Orbit` and `Dramatic Look-Back` cuts.
- **Add `mask.mp4` (`@Video3`) on Tight 2-Character Clashes:** Prevents Kuro's and Shiro's limbs/outfits from bleeding into each other during blade locks and close parries.

---

## 4. Prompt & Beat Pacing Structure
- **Lock Style on Line 1:** Start every prompt with `[Global Style: 2D theatrical anime, crisp hand-drawn ink lines, 2-tone cel shading, zero 3D CGI]` to prevent aesthetic drift across cuts.
- **2–3 Seconds Per Beat:** Give each bracketed timestamp block (`[0.0-2.5s]`, `[2.5-5.0s]`) **one primary action verb + one DP camera cue** (`24mm low-angle push-in`, `locked-off tripod`, `32mm rapid orbit`). Too many micro-beats under 1s cause morphing.
- **Hide Long-Fight Seams on Impact Frames:** Split 60s duels into **15s or 30s passes** directly on a **B&W Sakuga Impact Frame** or hard camera cut so segment joins are invisible.

---

## 5. Lip-Sync + Lossless Audio Min/Max
- **Mux DRY dialogue only** (no BGM, no sword SFX) into `guide.mp4` (`@Video1`) AND include the exact spoken script in **`"double quotes"`** tied to `@ImageN` (`[2.0-4.5s] @Image1 (Kuro) says: "Your blade is already too slow."`).
- **Post-Paint Master Mux (FFmpeg):** Strip Seedance's re-synthesized audio and mux back the lossless master mix (ElevenLabs/local dialogue + SFX + Music BGM) from our **Voice & Audio** studio.

---

## 6. Avoid Upstream Moderation Rejections (HTTP 403 / 422)
- ByteDance's upstream biometric face scanner aggressively blocks **photorealistic human faces** (even when `enable_safety_checker: false`). Keep character sheets unmistakably **2D ink-and-cel anime** to avoid false positives.
- Route anything upstream moderation blocks through the **local ComfyUI + Wan VACE** fallback using the exact same `guide.mp4` + `depth.mp4` + `mask.mp4` bundle.
