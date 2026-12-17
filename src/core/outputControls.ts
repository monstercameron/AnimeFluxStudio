import {z} from 'zod';

export const adjustmentFields={
  brightness:z.number().min(-1).max(1).optional().describe('Additive picture brightness, neutral 0.'),
  contrast:z.number().min(0).max(2).optional().describe('Picture contrast around middle gray, neutral 1.'),
  saturation:z.number().min(0).max(2).optional().describe('Color saturation, 0 grayscale, neutral 1.'),
  temperature:z.number().min(-1).max(1).optional().describe('Color temperature shift (-1 cool blue, 0 neutral, +1 warm amber).'),
  tint:z.number().min(-1).max(1).optional().describe('Green/magenta tint shift (-1 green, 0 neutral, +1 magenta).'),
  shadows:z.number().min(-1).max(1).optional().describe('Shadow lift or crush (-1 crushed, 0 neutral, +1 lifted).'),
  highlights:z.number().min(-1).max(1).optional().describe('Highlight rolloff or lift (-1 rolled off, 0 neutral, +1 boosted).'),
  vignette:z.number().min(0).max(1).optional().describe('Cinematic edge darkening, neutral 0.'),
  bloom:z.number().min(0).max(1).optional().describe('Subtle theatrical anime halation/bloom glow, neutral 0.'),
  celSharpen:z.number().min(0).max(1).optional().describe('Subtle anime cel-ink linework micro-sharpening (unsharp), neutral 0.'),
  grain:z.number().min(0).max(1).optional().describe('Subtle 35mm anime film grain, neutral 0.'),
  lutPath:z.string().min(1).max(400).optional().describe('Optional .cube 3D LUT file inside studio media roots (assets/ or exports/).'),
  gainDb:z.number().min(-60).max(12).optional().describe('Audio gain in decibels, neutral 0.'),
  balance:z.number().min(-1).max(1).optional().describe('Stereo balance. -1 left only, 0 centered, 1 right only.'),
};
const adjustments=z.object(adjustmentFields);
export type Adjustments=z.infer<typeof adjustments>;
export function hasBasicGrade(a:Adjustments) {
  return (a.brightness ?? 0)!==0 || (a.contrast ?? 1)!==1 || (a.saturation ?? 1)!==1;
}
export function hasFinishing(a:Adjustments) {
  return (a.temperature ?? 0)!==0 || (a.tint ?? 0)!==0 || (a.shadows ?? 0)!==0 || (a.highlights ?? 0)!==0 ||
    (a.vignette ?? 0)!==0 || (a.bloom ?? 0)!==0 || (a.celSharpen ?? 0)!==0 || (a.grain ?? 0)!==0 || !!a.lutPath?.trim();
}
export function hasGrade(a:Adjustments) {
  return hasBasicGrade(a) || hasFinishing(a);
}
export function stereoGains(clip:Adjustments,master:Adjustments) {
  const level=10**(((clip.gainDb ?? 0)+(master.gainDb ?? 0))/20);
  const c=clip.balance ?? 0,m=master.balance ?? 0;
  return [level*(1-Math.max(0,c))*(1-Math.max(0,m)),level*(1+Math.min(0,c))*(1+Math.min(0,m))] as const;
}
