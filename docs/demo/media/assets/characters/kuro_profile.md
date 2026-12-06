# Character Profile — Kuro (Crimson Ronin)

| Field | Value |
| :--- | :--- |
| **Actor ID** | `kuro` |
| **Full Name** | Kuro (Crimson Ronin) |
| **Role / Archetype** | Brooding Wandering Swordsman / Shonen Action Protagonist |
| **3D Rig Proportions** | `shonen` (1:7 head-to-body ratio) |
| **Hair Proxy** | `spiky` (`#1e293b` dark navy-black) |
| **Right Hand Prop** | `katana` (tactical black-wrapped hilt, crimson ito, curved steel blade) |
| **Left Hand Prop** | `none` (free for iai scabbard grip / balance / hand-to-hand parry) |
| **Cloak / Secondary Motion** | `true` — Flowing crimson half-cloak & scarf (`#e11d48`) |
| **Reference Sheet** | `assets/characters/kuro_sheet.jpg` (Seedance `@Image1`) |

---

## 1. Visual Identity & Color Palette
| Role | Hex | Usage |
| :--- | :--- | :--- |
| **Skin** | `#f6d5be` | Fair, sharp anime jawline, battle-focused brow |
| **Hair** | `#1e293b` | Windswept dark navy-black spiky silhouette |
| **Outfit Primary** | `#334155` | Layered dark slate modern-samurai haori jacket |
| **Outfit Secondary** | `#0f172a` | Deep charcoal-navy tactical hakama & wraps |
| **Accent** | `#e11d48` | Crimson eyes, flowing scarf/cloak, hilt wrap, boot straps |

---

## 2. Personality & Combat Style
- **Temperament**: Stoic, calculating, speaks rarely; explosive intensity once the blade leaves the scabbard.
- **Fighting Style**: *Crimson Iaijutsu* — low-center coiled stances (`sword_draw`), sudden 15fps snap bursts (`dash_lean`, `sprint_naruto`), aerial counters (`wall_kick_flip`, `midair_slash`), and decisive single-stroke finishes.
- **Signature Motifs**: Raindrops freezing during hitstop frames, crimson scarf whipping behind his silhouette, stark B&W sakuga impact frames on blade contact.

---

## 3. Seedance 2.5 & Rig Mapping Notes
- **Asset Binding**: Always bound to `@Image1` in `compileSeedancePrompt`.
- **Semantic Mask Palette**: Skin `#ff4d6d`, Hair `#ffb703`, Top `#00f5d4`, Legs `#00bbf9`, Accent `#9b5de5`, Katana `#fee440` (non-overlapping with Rival Shiro).
- **Recommended Hype Warp**: `0.75`–`1.10` for Gainax blade foreshortening and crimson katana smear arcs during peak slashes.
- **Recommended Camera Pairings**: `low_angle_hero (24mm)`, `eye_strip_ecu (85mm)`, `sakuga_orbit (32mm)`, `diagonal_slash_tilt (-24°)`, `whip_pan_reveal (35mm)`.
