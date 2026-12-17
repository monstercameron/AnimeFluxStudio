import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { buildPrecisionMeta, roundSec } from './audioPrecision';
import { resolveFontTtfPath } from './fonts';
import { createLogger } from './logger';
import { loadCut, saveCut } from './sequence';

const log = createLogger('title-cards');

export const titleCardTemplateSchema = z.enum([
  'episode_title_horizontal',
  'episode_title_vertical_jp',
  'thriller_chyron',
  'character_intro',
  'act_eyecatch',
  'end_card',
]);
export type TitleCardTemplate = z.infer<typeof titleCardTemplateSchema>;

export const createTitleCardInput = z.object({
  template: titleCardTemplateSchema.describe(
    'Card layout: episode_title_horizontal, episode_title_vertical_jp (authentic Japanese tategaki column), thriller_chyron (location/time HUD bar), character_intro (anime lower-third slash plate), act_eyecatch, or end_card.'
  ),
  title: z.string().trim().min(1).max(200).describe('Primary display text (supports Japanese kanji/kana and Latin text).'),
  subtitle: z.string().trim().max(300).optional().describe('Optional secondary line, English translation, timestamp, or role epithet.'),
  kicker: z.string().trim().max(120).optional().describe('Optional small top label (e.g. "EPISODE 01", "SECTOR 4 // EMERGENCY", "ACT II").'),
  fontFamily: z.string().trim().min(1).max(120).optional().describe('Primary Google Font family (auto-installed into assets/fonts/ if needed; smart default per template).'),
  subtitleFontFamily: z.string().trim().min(1).max(120).optional().describe('Optional secondary Google Font family for subtitle/kicker.'),
  primaryColor: z.string().regex(/^#[a-f\d]{6}$/i).default('#f5f2eb').describe('Primary text hex color (default warm anime ivory #f5f2eb).'),
  accentColor: z.string().regex(/^#[a-f\d]{6}$/i).default('#c83228').describe('Accent divider/bar hex color (default crimson #c83228).'),
  backgroundOpacity: z.number().min(0).max(1).default(0).describe('Full-frame backdrop opacity (0 = transparent overlay over picture, 1 = solid dark card).'),
  align: z.enum(['left', 'center', 'right']).default('center').describe('Horizontal anchor for vertical titles, chyrons, or character plates.'),
  width: z.number().int().min(640).max(3840).default(1920).describe('Output PNG width in pixels (default 1920).'),
  height: z.number().int().min(360).max(2160).default(1080).describe('Output PNG height in pixels (default 1080).'),
  fileName: z.string().trim().min(1).max(120).optional().describe('Optional base filename (saved under assets/edit-media/titles/<name>.png).'),
  autoInstallFont: z.boolean().default(true).describe('Automatically download requested Google Font .ttf into assets/fonts/ if not already installed.'),
  placeInSequence: z
    .object({
      cutId: z.string().uuid().optional().describe('Optional episode cut ID (omit for series default cut).'),
      revision: z.number().int().nonnegative().describe('Expected saved cut revision.'),
      startSec: z.number().nonnegative().describe('Timeline start in seconds.'),
      endSec: z.number().positive().describe('Timeline end in seconds.'),
      fadeIn: z.number().min(0).max(5).default(0.45),
      fadeOut: z.number().min(0).max(5).default(0.55),
    })
    .optional()
    .describe('Optional: immediately insert the rendered title card onto the saved sequence timeline as an image layer.'),
});

function defaultFontsForTemplate(template: TitleCardTemplate, title: string): { primary: string; secondary: string } {
  const hasJapanese = /[\u3040-\u30ff\u4e00-\u9faf]/.test(title);
  if (template === 'episode_title_vertical_jp' || (hasJapanese && (template === 'episode_title_horizontal' || template === 'end_card'))) {
    return { primary: 'Shippori Mincho', secondary: 'Cinzel' };
  }
  switch (template) {
    case 'thriller_chyron':
      return { primary: 'Chakra Petch', secondary: 'Share Tech Mono' };
    case 'character_intro':
      return { primary: 'Oswald', secondary: 'Barlow Condensed' };
    case 'act_eyecatch':
      return { primary: 'Bebas Neue', secondary: 'Barlow Condensed' };
    case 'end_card':
      return { primary: 'Cinzel', secondary: 'Inter' };
    default:
      return { primary: 'Cinzel', secondary: 'Inter' };
  }
}

const PYTHON_RENDER_SCRIPT = String.raw`
import json, sys, os, math
from PIL import Image, ImageDraw, ImageFont, ImageFilter

cfg = json.loads(sys.stdin.read())
W, H = int(cfg["width"]), int(cfg["height"])
template = cfg["template"]
title = cfg["title"]
subtitle = cfg.get("subtitle") or ""
kicker = cfg.get("kicker") or ""
align = cfg.get("align", "center")
bg_alpha = int(round(max(0.0, min(1.0, float(cfg.get("backgroundOpacity", 0.0)))) * 255))

def hex_rgb(h, fallback=(245, 242, 235)):
    h = (h or "").lstrip("#")
    if len(h) != 6: return fallback
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))

primary = hex_rgb(cfg.get("primaryColor"), (245, 242, 235))
accent = hex_rgb(cfg.get("accentColor"), (200, 50, 40))

def load_font(ttf_path, size):
    candidates = [p for p in [ttf_path] if p and os.path.isfile(p)]
    if os.name == "nt":
        candidates += [
            r"C:\Windows\Fonts\YuGothB.ttc",
            r"C:\Windows\Fonts\yumin.ttf",
            r"C:\Windows\Fonts\segoeui.ttf",
            r"C:\Windows\Fonts\arialbd.ttf",
        ]
    else:
        candidates += ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"]
    for c in candidates:
        try:
            return ImageFont.truetype(c, max(10, int(round(size))))
        except Exception:
            pass
    return ImageFont.load_default()

canvas = Image.new("RGBA", (W, H), (8, 9, 12, bg_alpha))
glow_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
shadow_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
fg_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))

gd = ImageDraw.Draw(glow_layer)
sd = ImageDraw.Draw(shadow_layer)
fd = ImageDraw.Draw(fg_layer)

def text_with_shadow(x, y, txt, font, fill, anchor="mm", shadow_off=4, glow_rgba=None):
    if glow_rgba:
        gd.text((x, y), txt, font=font, fill=glow_rgba, anchor=anchor)
    sd.text((x + shadow_off, y + shadow_off), txt, font=font, fill=(0, 0, 0, 215), anchor=anchor)
    fd.text((x, y), txt, font=font, fill=fill, anchor=anchor)

def draw_tracked_text(cx, cy, txt, font, fill, tracking=0, anchor_x="center", shadow_off=3, glow_rgba=None):
    chars = list(txt)
    if not chars: return 0
    widths = [fd.textlength(ch, font=font) for ch in chars]
    total_w = sum(widths) + tracking * max(0, len(chars) - 1)
    if anchor_x == "center": x = cx - total_w / 2.0
    elif anchor_x == "right": x = cx - total_w
    else: x = cx
    for ch, cw in zip(chars, widths):
        mx = x + cw / 2.0
        text_with_shadow(mx, cy, ch, font, fill, anchor="mm", shadow_off=shadow_off, glow_rgba=glow_rgba)
        x += cw + tracking
    return total_w

p_ttf = cfg.get("primaryTtf")
s_ttf = cfg.get("secondaryTtf") or p_ttf

if template == "episode_title_vertical_jp":
    col_x = int(W * (0.83 if align != "left" else 0.17))
    chars = list(title)
    f_size = int(min(H * 0.088, (H * 0.62) / max(1, len(chars))))
    f_main = load_font(p_ttf, f_size)
    f_sub = load_font(s_ttf, int(H * 0.025))
    f_kick = load_font(s_ttf, int(H * 0.019))
    step_y = int(f_size * 1.16)
    total_h = step_y * len(chars)
    start_y = int((H - total_h) * 0.44) + step_y // 2
    # Vertical subtle crimson rule beside column
    rule_x = col_x - int(f_size * 0.85) if align != "left" else col_x + int(f_size * 0.85)
    fd.rectangle([rule_x, start_y - f_size // 2, rule_x + max(2, W // 640), start_y + total_h - f_size // 2], fill=(*accent, 235))
    for i, ch in enumerate(chars):
        cy = start_y + i * step_y
        text_with_shadow(col_x, cy, ch, f_main, (*primary, 255), anchor="mm", shadow_off=4, glow_rgba=(*primary, 95))
    if subtitle:
        sub_y = min(int(H * 0.89), start_y + total_h + int(H * 0.04))
        draw_tracked_text(col_x, sub_y, subtitle.upper(), f_sub, (*primary, 225), tracking=max(3, W // 360), anchor_x="center", shadow_off=3)
    if kicker:
        draw_tracked_text(col_x, max(int(H * 0.08), start_y - int(f_size * 0.95)), kicker.upper(), f_kick, (*accent, 240), tracking=4, anchor_x="center", shadow_off=2)

elif template == "thriller_chyron":
    # Tactical urban thriller location / timestamp HUD lower-left or lower-right
    pad_x = int(W * 0.055)
    base_y = int(H * 0.83)
    f_main = load_font(p_ttf, int(H * 0.042))
    f_sub = load_font(s_ttf, int(H * 0.023))
    f_kick = load_font(s_ttf, int(H * 0.018))
    main_w = fd.textlength(title.upper(), font=f_main) + len(title) * 3
    sub_w = fd.textlength(subtitle.upper(), font=f_sub) + len(subtitle) * 2 if subtitle else 0
    kick_w = fd.textlength(kicker.upper(), font=f_kick) + len(kicker) * 3 if kicker else 0
    box_w = int(max(main_w, sub_w, kick_w) + W * 0.055)
    box_h = int(H * (0.125 if subtitle else 0.085) + (H * 0.028 if kicker else 0))
    x0 = pad_x if align != "right" else W - pad_x - box_w
    y0 = base_y - box_h // 2
    # Translucent dark slate backing plate + sharp left accent bar
    fd.rectangle([x0, y0, x0 + box_w, y0 + box_h], fill=(8, 10, 15, 200))
    bar_w = max(5, W // 260)
    fd.rectangle([x0, y0, x0 + bar_w, y0 + box_h], fill=(*accent, 255))
    gd.rectangle([x0, y0, x0 + bar_w, y0 + box_h], fill=(*accent, 150))
    # Subtle top/bottom hairline borders
    fd.line([(x0 + bar_w, y0), (x0 + box_w, y0)], fill=(255, 255, 255, 55), width=1)
    fd.line([(x0 + bar_w, y0 + box_h), (x0 + box_w, y0 + box_h)], fill=(255, 255, 255, 55), width=1)
    tx = x0 + bar_w + int(W * 0.018)
    cur_y = y0 + int(H * 0.022)
    if kicker:
        draw_tracked_text(tx, cur_y, kicker.upper(), f_kick, (*accent, 245), tracking=3, anchor_x="left", shadow_off=2)
        cur_y += int(H * 0.032)
    draw_tracked_text(tx, cur_y + int(H * 0.016), title.upper(), f_main, (*primary, 255), tracking=2, anchor_x="left", shadow_off=3)
    if subtitle:
        draw_tracked_text(tx, cur_y + int(H * 0.060), subtitle.upper(), f_sub, (205, 212, 224, 235), tracking=2, anchor_x="left", shadow_off=2)

elif template == "character_intro":
    # Classic anime slanted lower-third character nameplate
    pad_x = int(W * 0.06)
    base_y = int(H * 0.78)
    f_main = load_font(p_ttf, int(H * 0.068))
    f_sub = load_font(s_ttf, int(H * 0.028))
    f_kick = load_font(s_ttf, int(H * 0.020))
    main_w = fd.textlength(title, font=f_main) + len(title) * 2
    sub_w = fd.textlength(subtitle, font=f_sub) if subtitle else 0
    plate_w = int(max(main_w, sub_w) + W * 0.08)
    plate_h = int(H * 0.145)
    slant = int(W * 0.025)
    x0 = pad_x if align != "right" else W - pad_x - plate_w
    y0 = base_y - plate_h // 2
    poly = [(x0 + slant, y0), (x0 + plate_w, y0), (x0 + plate_w - slant, y0 + plate_h), (x0, y0 + plate_h)]
    fd.polygon(poly, fill=(10, 12, 18, 210))
    slash = [(x0 + slant, y0), (x0 + slant + max(8, W // 180), y0), (x0 + max(8, W // 180), y0 + plate_h), (x0, y0 + plate_h)]
    fd.polygon(slash, fill=(*accent, 255))
    tx = x0 + slant + int(W * 0.024)
    if kicker:
        draw_tracked_text(tx, y0 + int(plate_h * 0.18), kicker.upper(), f_kick, (*accent, 245), tracking=4, anchor_x="left", shadow_off=2)
    text_with_shadow(tx, y0 + int(plate_h * 0.50), title, f_main, (*primary, 255), anchor="lm", shadow_off=4, glow_rgba=(*primary, 75))
    if subtitle:
        draw_tracked_text(tx, y0 + int(plate_h * 0.82), subtitle, f_sub, (215, 218, 226, 235), tracking=2, anchor_x="left", shadow_off=2)

elif template == "act_eyecatch":
    f_main = load_font(p_ttf, int(H * 0.105))
    f_sub = load_font(s_ttf, int(H * 0.032))
    f_kick = load_font(s_ttf, int(H * 0.022))
    cx, cy = W // 2, H // 2
    if kicker:
        draw_tracked_text(cx, cy - int(H * 0.11), kicker.upper(), f_kick, (*accent, 250), tracking=8, anchor_x="center", shadow_off=2)
    w_main = draw_tracked_text(cx, cy, title.upper(), f_main, (*primary, 255), tracking=6, anchor_x="center", shadow_off=5, glow_rgba=(*primary, 100))
    rule_w = int(max(W * 0.18, min(W * 0.60, w_main * 0.72)))
    fd.rectangle([cx - rule_w // 2, cy + int(H * 0.075), cx + rule_w // 2, cy + int(H * 0.075) + max(3, H // 320)], fill=(*accent, 245))
    if subtitle:
        draw_tracked_text(cx, cy + int(H * 0.125), subtitle.upper(), f_sub, (*primary, 225), tracking=5, anchor_x="center", shadow_off=3)

elif template == "end_card":
    f_main = load_font(p_ttf, int(H * 0.115))
    f_sub = load_font(s_ttf, int(H * 0.028))
    f_kick = load_font(s_ttf, int(H * 0.020))
    cx, cy = W // 2, int(H * 0.46)
    text_with_shadow(cx, cy, title, f_main, (*primary, 255), anchor="mm", shadow_off=4, glow_rgba=(*primary, 95))
    rule_w = int(W * 0.08)
    fd.rectangle([cx - rule_w // 2, cy + int(H * 0.095), cx + rule_w // 2, cy + int(H * 0.095) + max(2, H // 420)], fill=(*accent, 240))
    if subtitle:
        draw_tracked_text(cx, cy + int(H * 0.145), subtitle.upper(), f_sub, (*primary, 220), tracking=6, anchor_x="center", shadow_off=3)
    if kicker:
        draw_tracked_text(cx, cy + int(H * 0.21), kicker.upper(), f_kick, (180, 185, 196, 200), tracking=4, anchor_x="center", shadow_off=2)

else:  # episode_title_horizontal
    f_main = load_font(p_ttf, int(H * 0.086))
    f_sub = load_font(s_ttf, int(H * 0.030))
    f_kick = load_font(s_ttf, int(H * 0.022))
    cx = W // 2 if align == "center" else (int(W * 0.08) if align == "left" else int(W * 0.92))
    cy = int(H * 0.48)
    ax = align
    if kicker:
        draw_tracked_text(cx, cy - int(H * 0.095), kicker.upper(), f_kick, (*accent, 245), tracking=7, anchor_x=ax, shadow_off=2)
    w_main = draw_tracked_text(cx, cy, title, f_main, (*primary, 255), tracking=4, anchor_x=ax, shadow_off=5, glow_rgba=(*primary, 90))
    rule_w = int(max(W * 0.14, min(W * 0.48, w_main * 0.55)))
    rx0 = cx - rule_w // 2 if ax == "center" else (cx if ax == "left" else cx - rule_w)
    fd.rectangle([rx0, cy + int(H * 0.068), rx0 + rule_w, cy + int(H * 0.068) + max(3, H // 360)], fill=(*accent, 240))
    if subtitle:
        draw_tracked_text(cx, cy + int(H * 0.115), subtitle, f_sub, (*primary, 230), tracking=4, anchor_x=ax, shadow_off=3)

# Soft blur glow & shadow, then composite cleanly onto RGBA canvas
glow_blur = glow_layer.filter(ImageFilter.GaussianBlur(radius=max(4, int(H * 0.008))))
shadow_blur = shadow_layer.filter(ImageFilter.GaussianBlur(radius=max(2, int(H * 0.003))))
out = Image.alpha_composite(canvas, shadow_blur)
out = Image.alpha_composite(out, glow_blur)
out = Image.alpha_composite(out, fg_layer)

os.makedirs(os.path.dirname(cfg["outPath"]), exist_ok=True)
out.save(cfg["outPath"], "PNG")

# Also emit a compact 640px preview JPEG/PNG for agent visual QA
preview = out.copy()
preview.thumbnail((640, 360), Image.Resampling.LANCZOS)
# Composite preview onto dark slate checkerboard so transparent text is legible in vision QA
bg = Image.new("RGB", preview.size, (16, 19, 26))
bg.paste(preview, (0, 0), preview)
bg.save(cfg["previewPath"], "JPEG", quality=88)
print(json.dumps({"ok": True, "width": W, "height": H}))
`;

function runPythonTitleRenderer(payload: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'python',
      ['-c', PYTHON_RENDER_SCRIPT],
      { windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (err, _stdout, stderr) => {
        if (err) {
          reject(new Error(`Title card renderer failed: ${String(stderr || err.message).slice(-500)}`));
        } else {
          resolve();
        }
      }
    );
    child.stdin?.write(JSON.stringify(payload));
    child.stdin?.end();
  });
}

export async function createTitleCard(
  db: DatabaseSync | null,
  rawInput: z.input<typeof createTitleCardInput>
) {
  const input = createTitleCardInput.parse(rawInput);
  const defaults = defaultFontsForTemplate(input.template, input.title);
  const wantedPrimary = input.fontFamily ?? defaults.primary;
  const wantedSecondary = input.subtitleFontFamily ?? defaults.secondary;

  const [primaryResolved, secondaryResolved] = await Promise.all([
    resolveFontTtfPath(wantedPrimary, { weight: 700, autoInstall: input.autoInstallFont }),
    resolveFontTtfPath(wantedSecondary, { weight: 400, autoInstall: input.autoInstallFont }),
  ]);

  const safeSlug = (input.fileName ?? `${input.template}-${input.title.slice(0, 32)}`)
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'title-card';
  const uniqueName = `${safeSlug}-${randomUUID().slice(0, 8)}.png`;
  const relativePath = `assets/edit-media/titles/${uniqueName}`;
  const outPath = path.resolve(relativePath);
  const previewPath = path.resolve('assets', 'edit-media', 'titles', `.preview-${uniqueName}.jpg`);

  await runPythonTitleRenderer({
    template: input.template,
    title: input.title,
    subtitle: input.subtitle ?? '',
    kicker: input.kicker ?? '',
    primaryColor: input.primaryColor,
    accentColor: input.accentColor,
    backgroundOpacity: input.backgroundOpacity,
    align: input.align,
    width: input.width,
    height: input.height,
    primaryTtf: primaryResolved?.ttfPath ?? null,
    secondaryTtf: secondaryResolved?.ttfPath ?? null,
    outPath,
    previewPath,
  });

  const previewBuf = await fs.readFile(previewPath);
  await fs.rm(previewPath, { force: true }).catch(() => {});
  const stat = await fs.stat(outPath);

  let placement:
    | {
        cutId: string | null;
        revision: number;
        layerId: string;
        startSec: number;
        endSec: number;
        startFrame: number;
        endFrame: number;
      }
    | undefined;
  let seqFps: number | undefined;

  if (input.placeInSequence && db) {
    const p = input.placeInSequence;
    if (p.endSec <= p.startSec) {
      throw new Error('placeInSequence.endSec must be greater than startSec.');
    }
    const saved = loadCut(db, p.cutId);
    if (saved.revision !== p.revision) {
      throw new Error(
        `Stale revision: expected ${p.revision}, current is ${saved.revision}. Card PNG was still generated at ${relativePath}.`
      );
    }
    seqFps = saved.sequence.fps;
    const layerId = randomUUID();
    const nextSeq = {
      ...saved.sequence,
      layers: [
        ...saved.sequence.layers,
        {
          id: layerId,
          kind: 'image' as const,
          path: relativePath,
          start: roundSec(p.startSec),
          end: roundSec(p.endSec),
          anchor: 'center' as const,
          scale: 1,
          opacity: 1,
          fadeIn: roundSec(p.fadeIn),
          fadeOut: roundSec(p.fadeOut),
        },
      ],
    };
    const next = saveCut(db, p.revision, nextSeq, p.cutId);
    placement = {
      cutId: p.cutId ?? null,
      revision: next.revision,
      layerId,
      startSec: roundSec(p.startSec),
      endSec: roundSec(p.endSec),
      startFrame: Math.round(p.startSec * saved.sequence.fps),
      endFrame: Math.round(p.endSec * saved.sequence.fps),
    };
  }

  log.info('title_card.created', {
    template: input.template,
    path: relativePath,
    primaryFont: primaryResolved?.family ?? 'system-fallback',
    bytes: stat.size,
  });

  return {
    path: relativePath,
    bytes: stat.size,
    width: input.width,
    height: input.height,
    template: input.template,
    fontsUsed: {
      primary: primaryResolved?.family ?? `${wantedPrimary} (system fallback)`,
      secondary: secondaryResolved?.family ?? `${wantedSecondary} (system fallback)`,
    },
    placement: placement ?? null,
    previewBase64: previewBuf.toString('base64'),
    previewMimeType: 'image/jpeg' as const,
    precision: buildPrecisionMeta({
      timeResolutionMs: seqFps ? 1000 / seqFps : 0.1,
      fps: seqFps,
      uncertaintyNote: `Pixel-exact ${input.width}x${input.height} RGBA PNG rendered with TrueType outlines; timeline placement quantized to exact sequence frames when attached.`,
    }),
  };
}
