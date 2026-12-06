# Seedream (4.5 / 5.0+) — Anime Prompting & Multi-Reference Guide

> **Role in Anime Bones:** ByteDance's **Seedream** image model excels at high-consistency anime character sheets, multi-reference scene composition (up to **10 `image_urls`** on fal.ai), natural-language spatial editing, and precise `"quoted text"` rendering on props/signs.

---

## 1. Golden Rule: Natural Sentences Over Tag Spam
- **Do NOT use Stable Diffusion keyword soup** (`1boy, spiky hair, masterpiece, 8k, best quality`).
- **DO write clear, continuous natural-language sentences** with explicit spatial and visual instructions. Seedream parses grammar, subject-object relationships, and lighting holistically.

---

## 2. The "Locked Descriptor" Formula (Anti-Drift Anchor)
To prevent eye color, hair silhouette, or jawline from drifting across generations, create one **immutable identity sentence** from the Character Profile and paste it **verbatim** into every prompt:

> `[Shot / Lens / Angle]: A 2D anime illustration of [Name], a [age/build] with [exact hair color, length & silhouette], [eye shape & color], and [permanent markings/accessories].`

- **Keep ONLY permanent identity traits** in the locked block.
- Never alter the locked sentence unless you intentionally want a new base design.

---

## 3. The 4-Part Scene Prompt Blueprint
Order every prompt sequentially:
1. **Shot & Action** *(lead with framing — chest-up/medium shots preserve facial identity better than distant full-body shots)*
2. **Reference Binding** *(explicitly name `Image 1`, `Image 2`, etc. in upload order)*
3. **Environment & Lighting** *(setting, time of day, key light direction, rim light, weather)*
4. **Specific Anime Sub-Style** *(never just "anime style" — name the exact aesthetic: e.g., `modern MAPPA/ufotable theatrical cel-shading`, `90s hand-painted Cowboy Bebop cel anime`, `Studio Trigger bold geometric ink`)*

### Example (Character Sheet → Scene Plate)
> *"Medium close-up at eye level: Use the exact character from Image 1 — Kuro, a lean young samurai with sharp windswept dark navy-black spiky hair, fierce crimson eyes, and a tattered crimson scarf — standing in the moonlit bamboo courtyard from Image 2 in pouring rain. Cool blue moonlight from above-left with subtle crimson rim light along his cheek and katana hilt. High-end 2D theatrical anime, razor-sharp black ink outlines, crisp 2-tone cel shading, zero 3D CGI."*

---

## 4. Reference Image Editing Formula (fal.ai `image_urls`, up to 10 refs)
Seedream uses instruction-led natural language instead of manual masks:

`[Action Verb] + [Target Element / Image N] + [Exact Modification] + [Preservation Directive]`

- **Action Verbs:** `Replace`, `Swap`, `Add`, `Remove`, `Change`, `Place`, `Keep`.
- **Preservation Directive:** Always state what must stay untouched (*"Keeping the exact face, eye color, and hairstyle from Image 1, change his outfit to..."* or *"Keep the rest of the frame, lighting, and perspective unchanged"*).
- **Multi-Reference Character Sheet Lock (maps directly to Anime Bones' `✓` Checkmarked Timeline):**
  - Pass checkmarked views sequentially: `Image 1` = Main Portrait (face/hair authority), `Image 2` = Full Body Front (outfit authority), `Image 3` = 3/4 Action Pose (cloak/weapon authority).
  - Prompt: *"Synthesize a clean 4-view orthographic anime character turnaround model sheet (front, 3/4, side, back) strictly combining the face and hair from Image 1, the full outfit proportions from Image 2, and the katana/cloak details from Image 3. Flat light-gray studio background, uniform lighting, consistent proportions across every view."*

---

## 5. High-Leverage Tricks
- **Exact Text in Props/Signs:** Put any text on signs, books, or shirts in **double quotes** (e.g., a lantern reading `"月"` or a book titled `"CRIMSON"`).
- **State Changes (Wet Hair / Battle Damage / New Outfit):** Isolate the change explicitly (*"Keeping the exact face from Image 1, make his hair rain-soaked and add a sharp scar above his left eyebrow"*) and save extreme variants as new sub-references.
- **fal.ai Payload Defaults:**
  ```json
  {
    "prompt": "...",
    "image_urls": ["https://.../ref1.png", "https://.../ref2.png"],
    "image_size": "auto_2K",
    "num_images": 1,
    "enable_safety_checker": true
  }
  ```
