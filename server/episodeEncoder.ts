import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {Sequence} from '../src/core/sequence';
import {deliveryCodec,youtubeVideoKbps,type Delivery} from '../src/core/delivery';

export type VideoEncoder='h264_nvenc'|'hevc_nvenc'|'av1_nvenc'|'libx264'|'libx265'|'libsvtav1'|'libxeve';
const cpuEncoders={h264:'libx264',hevc:'libx265',av1:'libsvtav1',evc:'libxeve'} as const;
const gpuEncoders={h264:'h264_nvenc',hevc:'hevc_nvenc',av1:'av1_nvenc',evc:null} as const;
type Check={available:boolean;reason:string|null};
const exec=promisify(execFile),checks=new Map<string,{expires:number;value:Promise<Check>}>();
export function encoderArgs(encoder:VideoEncoder,preview:boolean,preset:Delivery='mp4_h264',fps=24,shortEdge=720) {
  const gpu=encoder.endsWith('_nvenc'),args=['-c:v',encoder],quality=preview?'25':'19';
  if(preset==='youtube_sdr'){
    args.push('-profile:v','high','-bf','2','-g',String(Math.max(1,Math.round(fps/2))),'-flags','+cgop','-coder','cabac',
      '-b:v',youtubeVideoKbps(shortEdge,fps)+'k','-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709','-color_range','tv');
    if(gpu)return [...args,'-preset','p5','-tune','hq','-rc','vbr','-forced-idr','1','-b_adapt','0'];
    return [...args,'-preset','veryfast','-threads','4','-x264-params','open-gop=0:b-adapt=0:scenecut=0'];
  }
  if(gpu){
    args.push('-preset',preview?'p2':'p5','-tune','hq','-rc','vbr','-cq',encoder==='av1_nvenc'?(preview?'32':'25'):quality,'-b:v','0');
    if(encoder==='h264_nvenc')args.push('-profile:v','high');
  }else if(encoder==='libxeve')args.push('-threads','4','-preset','fast','-tune','zerolatency','-qp',preview?'31':'26');
  else if(encoder==='libsvtav1')args.push('-preset',preview?'12':'10','-crf',preview?'37':'29','-svtav1-params','lp=4');
  else if(encoder==='libx265')args.push('-preset','veryfast','-crf',preview?'28':'22','-x265-params','pools=4:frame-threads=2:log-level=error');
  else args.push('-threads','4','-preset',preview?'ultrafast':'veryfast','-crf',quality);
  if(encoder==='hevc_nvenc' || encoder==='libx265')args.push('-tag:v','hvc1');
  return args;
}
export function probeEncoder(encoder:VideoEncoder,preset:Delivery,width:number,height:number,refresh=false) {
  const key=[encoder,preset,width,height].join('/'),cached=checks.get(key);
  if(!refresh && cached && cached.expires>Date.now())return cached.value;
  const value=exec('ffmpeg',['-hide_banner','-v','error','-nostdin','-f','lavfi','-i','color=s='+width+'x'+height+':r=24',
    '-frames:v','3','-pix_fmt','yuv420p',...encoderArgs(encoder,false,preset,24,Math.min(width,height)),'-f','framecrc','-'],
    {timeout:30000,windowsHide:true}).then(({stdout})=>{
      const count=stdout.split(/\r?\n/).filter(line=>/^\d+,/.test(line)).length;
      return count===3?{available:true,reason:null}:{available:false,reason:'The test encoder emitted '+count+' of 3 picture packets.'};
    },e=>({available:false,reason:String(e.stderr || e.message).trim().slice(-700)}));
  checks.set(key,{expires:Date.now()+60000,value});return value;
}
export async function inspectEncoder(mode:Sequence['encoder'],preset:Delivery,width:number,height:number,refresh=false) {
  const codec=deliveryCodec[preset],gpu=gpuEncoders[codec],cpu=cpuEncoders[codec];
  if(mode!=='cpu' && gpu){
    const result=await probeEncoder(gpu,preset,width,height,refresh);
    if(result.available || mode==='nvenc')return {encoder:gpu,codec,...result};
  }
  if(mode==='nvenc' && !gpu)return {encoder:null,codec,available:false,reason:'MPEG-5 EVC uses the software encoder. Select Automatic or CPU.'};
  return {encoder:cpu,codec,...await probeEncoder(cpu,preset,width,height,refresh)};
}
export async function chooseEncoder(mode:Sequence['encoder'],preset:Delivery,width:number,height:number):Promise<VideoEncoder>{
  const result=await inspectEncoder(mode,preset,width,height);
  if(!result.available || !result.encoder)throw Error('Cannot encode '+result.codec+' at '+width+' × '+height+'. '+result.reason);
  return result.encoder;
}
