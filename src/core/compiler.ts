import { cutNeedsNoPlate, plateCutFor, plateCutsInRange, plateFileBase, segmentPlateCuts } from './backgroundPlates';
import { getCameraPreset } from './cameras';
import { describeEnvironment, resolveEnvironment } from './environments';
import { getFxMacroDef } from './fxMacros';
import { getPropDef } from './props';
import { SeedanceTier, ShotState, WeatherKind } from './types';

/** A spoken line in a shot: quoted in the prompt for lip sync, and never split between two passes. */
export interface SpokenLine {
  start: number;
  end: number;
  characterId: string | null;
  text: string;
}

/**
 * The pictures that will actually go with the prompt, so its @Image numbers point at them: which
 * characters have a sheet, and whether there is a setting picture. Unknown: every one is assumed.
 */
export interface SeedancePictures {
  sheets: string[];
  environment: boolean;
}

/** One pass of a shot sent to the video model, in shot seconds. */
export interface SeedancePart {
  start: number;
  end: number;
}

export interface CompiledSeedancePayload {
  endpoint: string;
  draftCompleteEndpoint: string | null;
  segmentLabel: string;
  /** Which part of the shot this prompt covers, when the shot is longer than one pass. */
  segment: { index: number; total: number; start: number; end: number; length: number };
  /** Every pass of the shot, in order. */
  parts: SeedancePart[];
  prompt: string;
  body: {
    prompt: string;
    image_urls: string[];
    video_urls: string[];
    aspect_ratio: string;
    resolution: '480p' | '720p' | '1080p';
    duration: number;
    generate_audio: boolean;
  };
  warnings: string[];
}

const TIER_ENDPOINTS: Record<SeedanceTier, { r2v: string; draftComplete: string | null; maxDur: number }> = {
  'seedance-2.5-us': {
    r2v: 'bytedance/seedance-2.5/us/reference-to-video',
    draftComplete: 'bytedance/seedance-2.5/us/draft/complete',
    maxDur: 30,
  },
  'seedance-2.5-flash': {
    r2v: 'bytedance/seedance-2.5/flash/reference-to-video',
    draftComplete: 'bytedance/seedance-2.5/us/draft/complete',
    maxDur: 30,
  },
  'seedance-2.0': {
    r2v: 'bytedance/seedance-2.0/reference-to-video',
    draftComplete: null,
    maxDur: 15,
  },
  'seedance-2.0-fast': {
    r2v: 'bytedance/seedance-2.0/fast/reference-to-video',
    draftComplete: null,
    maxDur: 15,
  },
};

/** The shortest pass the video model takes. */
const MIN_PART_SEC = 4;

/**
 * Splits a shot into passes no longer than the model allows. Every break falls on a camera cut and
 * outside any spoken line, so a join hides behind a cut and no line is cut off; the split uses as few
 * passes as it can, as even in length as it can. Shots whose cuts allow no such split are sliced evenly.
 */
export function seedanceParts(shot: ShotState, lines: SpokenLine[] = [], maxDur = TIER_ENDPOINTS[shot.seedanceTier].maxDur): SeedancePart[] {
  const D = shot.duration;
  if (D <= maxDur + 1e-6) return [{ start: 0, end: D }];
  const inLine = (t: number) => lines.some((l) => t > l.start + 0.02 && t < l.end - 0.02);
  const cutStarts = shot.useAutoCameraCuts ? shot.cameraCuts.map((c) => c.startTime) : [];
  const pts = [0, ...[...new Set(cutStarts)].filter((t) => t > 0.01 && t < D - 0.01 && !inLine(t)).sort((a, b) => a - b), D];
  const fewest = Math.ceil(D / maxDur - 1e-9);
  for (let n = fewest; n < pts.length; n++) {
    const even = D / n;
    // cost[m][j]: best spread reaching point j with m passes; from[m][j]: the point before it
    const cost = Array.from({ length: n + 1 }, () => new Array<number>(pts.length).fill(Infinity));
    const from = Array.from({ length: n + 1 }, () => new Array<number>(pts.length).fill(-1));
    cost[0][0] = 0;
    for (let m = 1; m <= n; m++) {
      for (let j = 1; j < pts.length; j++) {
        for (let i = 0; i < j; i++) {
          const len = pts[j] - pts[i];
          if (len > maxDur + 1e-6 || len < MIN_PART_SEC || cost[m - 1][i] === Infinity) continue;
          const c = cost[m - 1][i] + (len - even) ** 2;
          if (c < cost[m][j]) {
            cost[m][j] = c;
            from[m][j] = i;
          }
        }
      }
    }
    if (cost[n][pts.length - 1] === Infinity) continue;
    const parts: SeedancePart[] = [];
    for (let m = n, j = pts.length - 1; m > 0; m--) {
      const i = from[m][j];
      parts.unshift({ start: pts[i], end: pts[j] });
      j = i;
    }
    return parts;
  }
  return Array.from({ length: fewest }, (_, i) => ({ start: (D * i) / fewest, end: (D * (i + 1)) / fewest }));
}

const shortName = (name: string) => name.replace(/\s*\(.*?\)\s*/g, ' ').trim() || name;

/**
 * Which extra passes Seedance can take with the guide. fal adds up the length of every video in a
 * request and refuses more than the model's limit (30 s for 2.5, 15 s for 2.0), so a long pass sends
 * the guide alone, a middling one the guide and depth, and a short one all three.
 */
export function passesThatFit(lenSec: number, maxDur: number, wantDepth: boolean, wantMask: boolean): { depth: boolean; mask: boolean } {
  const cap = maxDur + 0.2;
  const depth = wantDepth && lenSec * 2 <= cap;
  const mask = wantMask && lenSec * (2 + Number(depth)) <= cap;
  return { depth, mask };
}

/** The longest clip each Seedance tier takes, which is also its limit on all the videos of one request together. */
export function seedanceMaxDur(tier: SeedanceTier): number {
  return TIER_ENDPOINTS[tier].maxDur;
}

/** A plain colour word for a flat colour of the guide video's stand-ins, so the prompt can say which one is which character. */
export function colourWord(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return '';
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const light = (max + min) / 510;
  const sat = max === min ? 0 : (max - min) / (light > 0.5 ? 510 - max - min : max + min);
  if (light > 0.88) return 'white';
  if (light < 0.2) return 'black';
  if (sat < 0.3) return light > 0.6 ? 'light grey' : light > 0.4 ? 'grey' : 'dark grey';
  const d = max - min;
  const hue = (60 * (max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) + 360) % 360;
  if (hue < 15 || hue >= 340) return light < 0.3 ? 'dark red' : 'red';
  if (hue < 45) return light < 0.45 ? 'brown' : light > 0.6 ? 'tan' : 'orange';
  if (hue < 70) return 'yellow';
  if (hue < 165) return 'green';
  if (hue < 195) return 'teal';
  if (hue < 260) return light < 0.3 ? 'dark blue' : 'blue';
  if (hue < 300) return 'purple';
  return 'pink';
}

/** How a character's stand-in looks in the guide video: its flat body, hair and trim colours. */
function standInLook(c: ShotState['actors'][number]['character']): string {
  const body = colourWord(c.palette.outfitPrimary);
  const hair = colourWord(c.palette.hair);
  const trim = colourWord(c.palette.accent);
  return `the ${body || 'plain'} mannequin with ${hair || 'plain'} hair${trim ? ` and ${trim} trim` : ''}`;
}

/**
 * How the movement should look: drawn by an anime key animator, not captured or simulated.
 * Kept within the seinen rules of the style line: no smears, speed lines or stretch.
 */
function animeMotionDirective(weather: WeatherKind): string {
  const drawnWeather: Partial<Record<WeatherKind, string>> = {
    rain: ' Rain falls as drawn streaks, with splash cels where it hits the ground, steel and shoulders.',
    petals: ' Petals drift as drawn cels on the wind.',
    snow: ' Snow falls as drawn flakes.',
    embers: ' Embers rise as drawn sparks.',
  };
  return (
    'Anime acting and motion: every movement must look drawn by a Japanese anime key animator, never motion capture, rotoscope or 3D game animation. ' +
    'Characters move between strong, readable key poses and hold them; each action has a small anticipation, one fast decisive move and a settled follow-through. ' +
    'Hair, sleeves, hakama and sword cords trail in drawn secondary-motion arcs and come to rest. ' +
    'In dialogue the faces act in small held beats (a blink, eyes narrowing, a jaw setting, a slow turn of the head) with no constant idle sway, and mouths move in anime lip flaps only on the spoken words.' +
    (drawnWeather[weather] ?? '')
  );
}

export function compileSeedancePrompt(
  shot: ShotState,
  currentTime = 0,
  lines: SpokenLine[] = [],
  pictures?: SeedancePictures
): CompiledSeedancePayload {
  const tier = TIER_ENDPOINTS[shot.seedanceTier];
  const warnings: string[] = [];

  // Long shots go in several passes, broken at camera cuts; the playhead picks which one this is
  const parts = seedanceParts(shot, lines, tier.maxDur);
  const found = parts.findIndex((p) => currentTime < p.end - 1e-6);
  const segIndex = found < 0 ? parts.length - 1 : found;
  const segStart = parts[segIndex].start;
  const segEnd = parts[segIndex].end;
  const segLen = segEnd - segStart;
  const segDuration = Math.min(tier.maxDur, Math.max(MIN_PART_SEC, Math.round(segLen)));
  const totalSegments = parts.length;
  const segmentLabel =
    totalSegments > 1
      ? `Part ${segIndex + 1}/${totalSegments} (${segStart.toFixed(1)}s–${segEnd.toFixed(1)}s of ${shot.duration.toFixed(1)}s)`
      : `Full Shot (0s–${shot.duration.toFixed(1)}s)`;

  if (totalSegments > 1) {
    warnings.push(
      `Shot auto-segmented into ${totalSegments} ${shot.seedanceTier} passes at camera cuts, none over ${tier.maxDur}s. This is ${segmentLabel}.`
    );
  }

  const image_urls: string[] = [];
  const roleDirectives: string[] = [];

  // Character sheets first, in cast order; a character without one is described in words
  const imageOf = new Map<string, number>();
  for (const actor of shot.actors) {
    const c = actor.character;
    if (pictures && !pictures.sheets.includes(c.id)) continue;
    image_urls.push(`<upload:${c.id}_sheet.png>`);
    imageOf.set(c.id, image_urls.length);
  }
  // Written continuity rules say what each character carries; without them the props stand in
  const continuity = shot.continuityPrompt?.trim() ?? '';
  shot.actors.forEach((actor) => {
    const c = actor.character;
    const rPhrase = getPropDef(c.rightHandProp ?? (c.showKatana ? 'katana' : 'none')).promptPhrase;
    const lPhrase = getPropDef(c.leftHandProp ?? 'none').promptPhrase;
    const propsText = continuity ? '' : [rPhrase, lPhrase].filter(Boolean).join(' and ');
    const n = imageOf.get(c.id);
    if (n) {
      roleDirectives.push(
        `@Image${n} defines only ${c.name}: replace ${standInLook(c)} in @Video1 completely with this hand-drawn 2D anime character (exact face, hair, build and outfit${propsText ? `, ${propsText}` : ''}, crisp black sumi-e ink outlines, and 2-tone cel shading).`
      );
    } else {
      warnings.push(`${shortName(c.name)} has no character sheet, so the prompt can only describe them in words.`);
      roleDirectives.push(
        `Replace ${standInLook(c)} in @Video1 completely with ${c.name}, a hand-drawn 2D anime character${propsText ? ` ${propsText}` : ''}, keeping the same face, hair and outfit in every cut, with crisp black sumi-e ink outlines and 2-tone cel shading.`
      );
    }
  });
  if (imageOf.size > 0) {
    roleDirectives.push(
      'Use the character sheets for identity only: never show a sheet\'s layout, labels, plain backdrop, repeated figures or separate prop drawings in the film.'
    );
  }

  const envDesc = `${shot.environmentName}, ${describeEnvironment(resolveEnvironment(shot).environment)}`;
  let envIdx = 0;
  if (!pictures || pictures.environment) {
    image_urls.push(`<upload:${shot.environmentName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_env.png>`);
    envIdx = image_urls.length;
    roleDirectives.push(
      `@Image${envIdx} defines only the location: replace the entire 3D stage background of @Video1 completely with this hand-drawn 2D anime background painting (${envDesc}), keeping its architecture, palette, light and weather.`
    );
  } else {
    roleDirectives.push(`Replace the entire 3D stage background of @Video1 completely with a hand-drawn 2D anime background painting (${envDesc}).`);
  }

  // One background reference per camera angle, so every cut keeps its own layout and horizon
  const plateCuts = segmentPlateCuts(shot, segStart, segEnd, image_urls.length);
  const plateImage = new Map<string, number>();
  for (const cut of plateCuts) {
    image_urls.push(`<upload:plate_${plateFileBase(cut.id)}.png>`);
    plateImage.set(cut.id, image_urls.length);
  }
  if (plateCuts.length > 0) {
    roleDirectives.push(
      `Each camera angle has its own background reference, named in its beat below: it defines only that cut's empty background, so keep its layout, horizon and perspective exactly for the whole cut, painted ${envIdx ? `in the style of @Image${envIdx}` : 'in one consistent hand-drawn style'}.`
    );
  }
  // Cuts with the same angle share a picture; a cut left without one follows the setting picture
  const passCuts = plateCutsInRange(shot, segStart, segEnd);
  const bare = passCuts.filter((c) => !cutNeedsNoPlate(c, shot) && !plateCutFor(c, plateCuts)).length;
  if (bare > 0) {
    warnings.push(
      `This pass has more camera angles than there is room for background pictures; ${bare} cut${bare > 1 ? 's' : ''} follow${bare > 1 ? '' : 's'} the setting picture.`
    );
  }
  const backgroundOf = (cutId: string) => {
    const cut = passCuts.find((c) => c.id === cutId);
    const own = cut && !cutNeedsNoPlate(cut, shot) ? plateCutFor(cut, plateCuts) : undefined;
    return own && plateImage.has(own.id) ? ` Background: @Image${plateImage.get(own.id)}.` : '';
  };

  const video_urls = [`<upload:guide_seg${segIndex + 1}_15fps_packed24.mp4>`];
  roleDirectives.push(
    `@Video1 controls only staging, screen positions, choreography, weapon timing, camera framing and the timing of every cut: follow it strictly. Draw each character exactly where their mannequin is in @Video1, on the same side of the frame, facing the same way, in the same pose, in every cut; characters never swap places or identities unless @Video1 shows them cross. Completely discard 100% of @Video1's 3D mannequin surfaces, plastic doll anatomy, blocky set and flat 3D viewport lighting, rendering every frame as authentic hand-drawn 2D theatrical Japanese anime.`
  );

  // fal adds up the length of every video sent: the passes go only while the total stays within the cap
  const passes = passesThatFit(segLen, tier.maxDur, shot.includeDepthPass, shot.includeMaskPass);
  const dropped = [shot.includeDepthPass && !passes.depth ? 'depth' : '', shot.includeMaskPass && !passes.mask ? 'matte' : ''].filter(Boolean);
  if (dropped.length) {
    warnings.push(
      `At ${segLen.toFixed(1)}s this pass is too long to send the ${dropped.join(' and ')} video${dropped.length > 1 ? 's' : ''} too: Seedance takes ${tier.maxDur}s of video in all, so only ${1 + Number(passes.depth) + Number(passes.mask)} video${passes.depth || passes.mask ? 's go' : ' goes'}.`
    );
  }

  if (passes.depth) {
    video_urls.push(`<upload:depth_seg${segIndex + 1}.mp4>`);
    roleDirectives.push(
      `Use @Video${video_urls.length} depth pass to lock 3D spatial staging, blade distance, and parallax.`
    );
  }

  if (passes.mask) {
    video_urls.push(`<upload:mask_seg${segIndex + 1}.mp4>`);
    roleDirectives.push(
      `Use @Video${video_urls.length} multi-character semantic matte to cleanly separate ${imageOf.size >= 2 ? [...imageOf.values()].map((n) => `@Image${n}`).join(' and ') : 'the characters'} during close blade clashes.`
    );
  }

  const effectiveFps = Math.round(shot.fps / shot.cadence);
  const cadenceDesc = `deliberate ${effectiveFps}fps anime action cadence with snappy pose holds and impact frames (not floaty 24-30fps)`;

  // Build segment camera & beat timeline
  let beatLines: string;
  if (shot.useAutoCameraCuts && shot.cameraCuts.length > 0) {
    const segCuts = shot.cameraCuts.filter((c) => c.endTime > segStart + 0.01 && c.startTime < segEnd - 0.01);
    beatLines = segCuts
      .map((c) => {
        const relStart = Math.max(0, c.startTime - segStart).toFixed(1);
        const relEnd = Math.min(segDuration, c.endTime - segStart).toFixed(1);
        const cam = getCameraPreset(c.presetId);
        // A staging note already says what the cut shows, so the camera needs only its lens and name;
        // a note that names its own camera replaces even that
        const staging = shot.cutStaging?.[c.id]?.trim().replace(/[.\s]+$/, '') ?? '';
        const camera = /\bCamera:/i.test(staging)
          ? ''
          : staging
            ? ` Camera: ${cam.lensMm}mm ${cam.name.toLowerCase()}.`
            : ` Camera: ${cam.promptClause}.`;
        const label = /[.!?]$/.test(c.actLabel.trim()) ? c.actLabel.trim() : `${c.actLabel.trim()}.`;
        return `[${relStart}-${relEnd}s] ${label}${staging ? ` ${staging}.` : ''}${camera}${backgroundOf(c.id)}`;
      })
      .join('\n');
  } else {
    const cam = getCameraPreset(shot.cameraPresetId);
    const primary = shot.actors[0];
    const segKfs = (primary?.keyframes ?? []).filter((k) => k.time >= segStart && k.time <= segEnd);
    beatLines = `Camera: ${cam.promptClause}.${backgroundOf('main-camera')} ` +
      segKfs.map((k) => `[${(k.time - segStart).toFixed(1)}s] ${k.label}.`).join(' ');
  }

  const segFx = shot.fxMacros
    .filter((f) => f.startTime >= segStart && f.startTime < segEnd)
    .sort((a, b) => a.startTime - b.startTime)
    .map((f) => `[${(f.startTime - segStart).toFixed(1)}s FX] ${getFxMacroDef(f.macroId).promptCue}`)
    .join('; ');

  // The words spoken in this pass, quoted and tied to their speaker's picture, for lip sync
  const speaker = (characterId: string | null) => {
    const actor = characterId ? shot.actors.find((a) => a.character.id === characterId) : undefined;
    if (!actor) return 'A voice off screen';
    const n = imageOf.get(actor.character.id);
    return n ? `@Image${n} (${shortName(actor.character.name)})` : shortName(actor.character.name);
  };
  const spoken = lines
    .filter((l) => l.text.trim() && l.start >= segStart - 0.05 && l.start < segEnd - 0.05)
    .sort((a, b) => a.start - b.start)
    .map(
      (l) =>
        `[${Math.max(0, l.start - segStart).toFixed(1)}-${Math.min(segLen, l.end - segStart).toFixed(1)}s] ${speaker(l.characterId)} says: "${l.text.trim().replace(/"/g, "'")}"`
    )
    .join(' ');

  // The scene and its feeling, written per shot; without one, the place and the light stand in
  const scene = shot.scenePrompt?.trim()
    ? `Scene and mood: ${shot.scenePrompt.trim()}`
    : `Scene: ${shot.title.replace(/\s+—.*$/, '')}, at ${envDesc}.`;
  if (!shot.scenePrompt?.trim()) warnings.push('This shot has no scene and mood written, so the prompt names only the place and the light.');

  // What must never go wrong, in one closing line
  const cast = shot.actors.map((a) => shortName(a.character.name));
  const who =
    cast.length === 0
      ? 'no people appear'
      : `only ${cast.length === 1 ? cast[0] : `${cast.slice(0, -1).join(', ')} and ${cast[cast.length - 1]}`} appear${cast.length === 1 ? 's' : ''}, no one else`;
  const constraints =
    `Constraints: ${who}; ` +
    'each keeps the same face, hair and costume in every cut; no extra or duplicated swords, scabbards, hands or limbs; objects never teleport or change hands between cuts; ' +
    'hard cuts only, at the times given; real-time motion, no slow motion; no text, captions, labels, logos or watermark.';

  const prompt = [
    `[Global Style: ${shot.stylePrompt}, ${cadenceDesc}, zero 3D CGI texture bleed]`,
    scene,
    roleDirectives.join(' '),
    continuity ? `Props and continuity: ${continuity}` : '',
    animeMotionDirective(resolveEnvironment(shot).environment.weather),
    `Timeline, with a hard cut at each time, exactly as in @Video1:\n${beatLines}`,
    spoken ? `Dialogue, lip-synced to the voice track in @Video1, words exactly as written: ${spoken}` : '',
    segFx ? `Impact & Visual FX: ${segFx}.` : '',
    constraints,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    endpoint: tier.r2v,
    draftCompleteEndpoint: tier.draftComplete,
    segmentLabel,
    segment: { index: segIndex, total: totalSegments, start: segStart, end: segEnd, length: segLen },
    parts,
    prompt,
    body: {
      prompt,
      image_urls,
      video_urls,
      aspect_ratio: shot.aspectRatio,
      resolution: '480p',
      duration: segDuration,
      generate_audio: true,
    },
    warnings,
  };
}
