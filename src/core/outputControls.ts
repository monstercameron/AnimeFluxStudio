import {z} from 'zod';

export const adjustmentFields={
  brightness:z.number().min(-1).max(1).optional().describe('Additive picture brightness, neutral 0.'),
  contrast:z.number().min(0).max(2).optional().describe('Picture contrast around middle gray, neutral 1.'),
  saturation:z.number().min(0).max(2).optional().describe('Color saturation, 0 grayscale, neutral 1.'),
  gainDb:z.number().min(-60).max(12).optional().describe('Audio gain in decibels, neutral 0.'),
  balance:z.number().min(-1).max(1).optional().describe('Stereo balance. -1 left only, 0 centered, 1 right only.'),
};
const adjustments=z.object(adjustmentFields);
export type Adjustments=z.infer<typeof adjustments>;
export function hasGrade(a:Adjustments) {
  return (a.brightness ?? 0)!==0 || (a.contrast ?? 1)!==1 || (a.saturation ?? 1)!==1;
}
export function stereoGains(clip:Adjustments,master:Adjustments) {
  const level=10**(((clip.gainDb ?? 0)+(master.gainDb ?? 0))/20);
  const c=clip.balance ?? 0,m=master.balance ?? 0;
  return [level*(1-Math.max(0,c))*(1-Math.max(0,m)),level*(1+Math.min(0,c))*(1+Math.min(0,m))] as const;
}
