import {runFfmpeg} from './videoExporter';
import type {Mastering} from '../src/core/delivery';

type Measurement={integratedLufs:number|null;truePeakDbtp:number|null;loudnessRangeLu:number|null};
export type MasteringReport={settings:Mastering;before:Measurement;after?:Measurement;method:string;peakTrimDb:number;
  gainDb:number;correctionDb:number;passes:number;targetMet:boolean;limiterMarginDb:number};

/** Loudness within this many LU of target counts as on target. */
export const MASTERING_TOLERANCE_LU=0.3;
/** Renders allowed in one mastering run: the first gain plus up to three corrections. */
export const MASTERING_MAX_PASSES=4;
/** Headroom the limiter keeps below the ceiling for the AAC encode. Measured on a finished film, the 192k encode raised the true peak by 0.4 dB. */
export const MASTERING_PEAK_MARGIN_DB=0.6;

const round2=(n:number)=>Math.round(n*100)/100;
/** Linear limiter ceiling for a dBTP ceiling. */
export function limiterLinear(ceilingDbtp:number){return Math.pow(10,ceilingDbtp/20);}

export type MasteringPoint={gainDb:number;measuredLufs:number|null};
/**
 * Decides the next static gain from the measured loudness history.
 * `points[0]` is the untouched input (gain 0); each later point is a rendered pass, and the last one is current.
 * The input alone always asks for a render, so the peak limiter runs even when the input is already on target.
 * Loudness rises with gain but the limiter makes it convex, so once a point is above target the next gain is
 * interpolated between the nearest points below and above target. Before that, the step extrapolates the last
 * two points (slope capped at 2 dB per LU). It stops when more gain no longer makes the programme louder.
 */
export function nextMasteringGain(state:{targetLufs:number;points:MasteringPoint[];maxPasses?:number;toleranceLu?:number}):{done:boolean;gainDb:number}{
  const maxPasses=state.maxPasses ?? MASTERING_MAX_PASSES,tolerance=state.toleranceLu ?? MASTERING_TOLERANCE_LU;
  const target=state.targetLufs;
  const current=state.points[state.points.length-1],passes=state.points.length-1;
  if(current.measuredLufs===null)return {done:true,gainDb:current.gainDb};
  const miss=target-current.measuredLufs;
  if(passes>0 && (Math.abs(miss)<=tolerance || passes>=maxPasses))return {done:true,gainDb:current.gainDb};
  const measured=state.points.filter((p): p is {gainDb:number;measuredLufs:number} => p.measuredLufs!==null);
  const under=measured.filter(p=>p.measuredLufs<target).sort((a,b)=>b.gainDb-a.gainDb)[0];
  const over=measured.filter(p=>p.measuredLufs>target).sort((a,b)=>a.gainDb-b.gainDb)[0];
  if(under && over && under.gainDb<over.gainDb){
    const gainDb=under.gainDb+(target-under.measuredLufs)*(over.gainDb-under.gainDb)/(over.measuredLufs-under.measuredLufs);
    return {done:false,gainDb:round2(gainDb)};
  }
  let slope=1;
  if(passes>=2){
    const previous=state.points[state.points.length-2];
    if(previous.measuredLufs!==null){
      const dGain=current.gainDb-previous.gainDb,dLoud=current.measuredLufs-previous.measuredLufs;
      if(dGain>0 && dLoud<=0.05)return {done:true,gainDb:current.gainDb};
      if(dGain>0)slope=Math.min(2,Math.max(1,dGain/dLoud));
    }
  }
  return {done:false,gainDb:round2(current.gainDb+miss*slope)};
}

/** Gain chain: static gain, then a limiter at the true-peak ceiling run at 192 kHz so inter-sample peaks are caught. */
export function limitedGainFilter(gainDb:number,ceilingDbtp:number,marginDb=MASTERING_PEAK_MARGIN_DB){
  return 'volume='+gainDb.toFixed(3)+'dB,aresample=192000,alimiter=limit='+limiterLinear(ceilingDbtp-marginDb).toFixed(6)+':level=disabled';
}

/** Measures EBU R128 integrated loudness, loudness range and true peak of an ffmpeg input. */
async function measureAudio(input:string[],signal?:AbortSignal):Promise<Measurement>{
  const text=await runFfmpeg(['-hide_banner','-nostdin','-nostats','-v','info',...input,'-map','0:a:0',
    '-af','ebur128=peak=true:framelog=quiet','-f','null','-'],signal);
  const summary=text.slice(text.lastIndexOf('Summary:'));
  const field=(pattern:RegExp)=>{const n=Number(pattern.exec(summary)?.[1]);return Number.isFinite(n)?n:null;};
  // ebur128 reports silence as the -70 LUFS gate floor, which is not a loudness reading.
  const integrated=field(/Integrated loudness:\s*\n\s*I:\s*(-?[\d.]+)\s*LUFS/i);
  const integratedLufs=integrated!==null && integrated>-70 ? integrated : null;
  const loudnessRangeLu=field(/Loudness range:\s*\n\s*LRA:\s*([\d.]+)\s*LU/i);
  const truePeakDbtp=field(/True peak:\s*\n\s*Peak:\s*(-?[\d.]+)\s*dBFS/i);
  if(!/Integrated loudness/i.test(summary))throw Error('FFmpeg did not return the loudness measurement.');
  return {integratedLufs,truePeakDbtp,loudnessRangeLu};
}

async function renderMaster(concat:string,out:string,lengthSamples:number,prefix:string,signal?:AbortSignal){
  // -y: every pass rewrites the same file, and with -nostdin ffmpeg would otherwise decline and leave the old audio in place.
  await runFfmpeg(['-hide_banner','-nostdin','-nostats','-v','info','-y','-f','concat','-safe','1','-i',concat,'-map','0:a:0',
    '-af',prefix+',aresample=48000,apad,atrim=end_sample='+lengthSamples+',asetpts=N/SR/TB',
    '-ar','48000','-c:a','pcm_f32le','-rf64','auto',out],signal);
}

/**
 * Masters the programme to the target loudness under the true-peak ceiling.
 * `marginDb` is how far under the ceiling the limiter sits. The render raises it and masters again when the
 * encoded file still peaks over the ceiling, so the peak is fixed by limiting, never by turning the film down.
 */
export async function masterEpisodeAudio(concat:string,out:string,lengthSamples:number,settings:Mastering,signal?:AbortSignal,marginDb=MASTERING_PEAK_MARGIN_DB):Promise<MasteringReport>{
  const before=await measureAudio(['-f','concat','-safe','1','-i',concat],signal);
  let method:string,gainDb=0,firstGainDb=0,passes=0,after:Measurement|null=null;
  if(before.integratedLufs===null){
    // Too quiet to measure loudness: only guard the peak with a plain gain reduction, or pass through silence.
    gainDb=before.truePeakDbtp===null?0:Math.min(0,settings.ceilingDbtp-before.truePeakDbtp);
    method=before.truePeakDbtp===null?'silent':'peak_only';
    await renderMaster(concat,out,lengthSamples,'volume='+gainDb.toFixed(3)+'dB',signal);
    passes=1;
    after=await measureAudio(['-i',out],signal);
  }else{
    method='gain_limiter';
    const points:MasteringPoint[]=[{gainDb:0,measuredLufs:before.integratedLufs}];
    for(;;){
      const next=nextMasteringGain({targetLufs:settings.targetLufs,points});
      if(next.done)break;
      gainDb=next.gainDb;
      if(passes===0)firstGainDb=gainDb;
      await renderMaster(concat,out,lengthSamples,limitedGainFilter(gainDb,settings.ceilingDbtp,marginDb),signal);
      passes++;
      after=await measureAudio(['-i',out],signal);
      points.push({gainDb,measuredLufs:after.integratedLufs});
    }
  }
  if(!after)throw Error('Mastering made no render.');
  const measuredAfter=after;
  const targetMet=measuredAfter.integratedLufs!==null && Math.abs(settings.targetLufs-measuredAfter.integratedLufs)<=MASTERING_TOLERANCE_LU;
  return {settings,before,after:measuredAfter,method,peakTrimDb:0,gainDb,correctionDb:round2(gainDb-firstGainDb),passes,targetMet,limiterMarginDb:round2(marginDb)};
}
