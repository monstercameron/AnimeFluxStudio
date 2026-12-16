import {z} from 'zod';
import type {Sequence} from '../src/core/sequence';
import {stemRoles} from '../src/core/sequenceAudio';
import {AUDIO_SAMPLE_RATE_HZ,roundDb,roundSec} from './audioPrecision';
import {createLogger} from './logger';
import {audioInput,sourcePath} from './sequenceMedia';
import {withMixWindow} from './sequenceMix';
import {runFfmpeg} from './videoExporter';

const log=createLogger('audio-loudness');

export const loudnessTarget=z.object({
  targetLufs:z.number().min(-60).max(0).describe('Desired integrated loudness in LUFS.'),
  ceilingDbtp:z.number().min(-20).max(0).describe('Maximum permitted true peak after gain in dBTP.'),
});
export const loudnessWindow=z.object({startSeconds:z.number().nonnegative().default(0),windowSeconds:z.number().positive().max(30).default(30),
  stem:z.enum(stemRoles).optional(),target:loudnessTarget.optional()});
type Target=z.infer<typeof loudnessTarget>;
export async function measureLoudnessFile(file:string,target?:Target,signal?:AbortSignal){
  const done=log.time('loudness.measure',{file:file.split(/[\\/]/).pop(),sampleRateHz:AUDIO_SAMPLE_RATE_HZ,hasTarget:!!target});
  const report=await log.span('loudness.ebur128',{file:file.split(/[\\/]/).pop()},()=>
    runFfmpeg(['-hide_banner','-nostats','-v','info','-nostdin',...audioInput,'-i',file,
      '-map','0:a:0','-af',`aresample=${AUDIO_SAMPLE_RATE_HZ},ebur128=peak=true:framelog=verbose`,'-f','null','-'],signal));
  const summary=report.slice(report.lastIndexOf('Summary:'));
  function value(label:string){
    const field=new RegExp('^\\s*'+label+':\\s*([-\\d.]+|-inf)\\s','mi').exec(summary);
    if(!field){log.warn('loudness.parse.failed',{label});throw Error('FFmpeg did not return a complete EBU R128 measurement.');}
    const parsed=Number(field[1]);
    return Number.isFinite(parsed)?roundDb(parsed):null;
  }
  const reading=value('I'),integratedLufs=reading!==null && reading>-70?reading:null,truePeakDbtp=value('Peak');
  const loudnessRangeLu=value('LRA');
  let gainAdvice=null;
  if(target && integratedLufs!==null && truePeakDbtp!==null){
    const desired=target.targetLufs-integratedLufs,headroom=target.ceilingDbtp-truePeakDbtp;
    const gainDb=Math.min(desired,headroom);
    gainAdvice={...target,gainDb:roundDb(gainDb),peakLimited:headroom<desired,
      predictedLufs:roundDb(integratedLufs+gainDb),predictedPeakDbtp:roundDb(truePeakDbtp+gainDb)};
  }
  done({integratedLufs,truePeakDbtp,loudnessRangeLu,gainDb:gainAdvice?.gainDb ?? null,sampleRateHz:AUDIO_SAMPLE_RATE_HZ});
  return {sampleRateHz:AUDIO_SAMPLE_RATE_HZ,integratedLufs,truePeakDbtp,loudnessRangeLu,gainAdvice};
}
export async function measureEpisodeWindow(seq:Sequence,options:z.infer<typeof loudnessWindow>){
  const {startSeconds,windowSeconds,stem,target}=options;
  const done=log.time('loudness.episode',{stem:stem ?? 'mix',startSeconds:roundSec(startSeconds),windowSeconds:roundSec(windowSeconds),sampleRateHz:AUDIO_SAMPLE_RATE_HZ});
  const result=await withMixWindow(seq,startSeconds,windowSeconds,async(file,duration)=>({
    ...await measureLoudnessFile(file,target),
    startSeconds:roundSec(startSeconds),
    endSeconds:roundSec(Math.min(duration,startSeconds+windowSeconds)),
    stem:stem ?? 'mix',
  }),stem);
  done({stem:result.stem,startSeconds:result.startSeconds,endSeconds:result.endSeconds,integratedLufs:result.integratedLufs,truePeakDbtp:result.truePeakDbtp,loudnessRangeLu:result.loudnessRangeLu});
  return result;
}
export async function measureDelivery(relative:string,target?:Target){
  return measureLoudnessFile(await sourcePath(relative,'audio-analysis'),target);
}
