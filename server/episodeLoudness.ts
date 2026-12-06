import {z} from 'zod';
import type {Sequence} from '../src/core/sequence';
import {stemRoles} from '../src/core/sequenceAudio';
import {audioInput,sourcePath} from './sequenceMedia';
import {withMixWindow} from './sequenceMix';
import {runFfmpeg} from './videoExporter';

export const loudnessTarget=z.object({
  targetLufs:z.number().min(-60).max(0).describe('Desired integrated loudness in LUFS.'),
  ceilingDbtp:z.number().min(-20).max(0).describe('Maximum permitted true peak after gain in dBTP.'),
});
export const loudnessWindow=z.object({startSeconds:z.number().nonnegative().default(0),windowSeconds:z.number().positive().max(30).default(30),
  stem:z.enum(stemRoles).optional(),target:loudnessTarget.optional()});
type Target=z.infer<typeof loudnessTarget>;
export async function measureLoudnessFile(file:string,target?:Target,signal?:AbortSignal){
  const report=await runFfmpeg(['-hide_banner','-nostats','-v','info','-nostdin',...audioInput,'-i',file,
    '-map','0:a:0','-af','ebur128=peak=true:framelog=verbose','-f','null','-'],signal);
  const summary=report.slice(report.lastIndexOf('Summary:'));
  function value(label:string){
    const field=new RegExp('^\\s*'+label+':\\s*([-\\d.]+|-inf)\\s','mi').exec(summary);
    if(!field)throw Error('FFmpeg did not return a complete EBU R128 measurement.');
    return Number.isFinite(Number(field[1]))?Number(field[1]):null;
  }
  const reading=value('I'),integratedLufs=reading!==null && reading> -70?reading:null,truePeakDbtp=value('Peak');
  const loudnessRangeLu=value('LRA');
  let gainAdvice=null;
  if(target && integratedLufs!==null && truePeakDbtp!==null){
    const desired=target.targetLufs-integratedLufs,headroom=target.ceilingDbtp-truePeakDbtp;
    const gainDb=Math.min(desired,headroom);
    gainAdvice={...target,gainDb:Number(gainDb.toFixed(2)),peakLimited:headroom<desired,
      predictedLufs:Number((integratedLufs+gainDb).toFixed(2)),predictedPeakDbtp:Number((truePeakDbtp+gainDb).toFixed(2))};
  }
  return {integratedLufs,truePeakDbtp,loudnessRangeLu,gainAdvice};
}
export async function measureEpisodeWindow(seq:Sequence,options:z.infer<typeof loudnessWindow>){
  const {startSeconds,windowSeconds,stem,target}=options;
  return withMixWindow(seq,startSeconds,windowSeconds,async(file,duration)=>({
    ...await measureLoudnessFile(file,target),startSeconds,endSeconds:Math.min(duration,startSeconds+windowSeconds),stem:stem ?? 'mix',
  }),stem);
}
export async function measureDelivery(relative:string,target?:Target){
  return measureLoudnessFile(await sourcePath(relative,'audio-analysis'),target);
}
