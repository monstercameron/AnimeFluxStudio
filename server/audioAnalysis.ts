import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import buildVad,{VADMode} from '@ozymandiasthegreat/vad';
import {z} from 'zod';
import {sourcePath} from './sequence';
import {createLogger} from './logger';
import {findAudioAttacks,type AudioAttack} from './audioTransients';

const log=createLogger('audio-analysis');

export const audioWindow=z.object({
  path:z.string().min(1).describe('Gallery audio/video path, or the path returned by render_video_sequence.'),
  startSeconds:z.number().nonnegative().default(0).describe('Offset from the start of the media file.'),
  windowSeconds:z.number().positive().max(30).default(30).describe('Analyze up to 30 seconds per call. Continue at nextStartSeconds.'),
});
const exec=promisify(execFile);
const inputOptions=['-v','error','-protocol_whitelist','file','-format_whitelist','mov,matroska,webm,wav,mp3,ogg,flac,aac'];
const sampleRate=48000;
let vadClass:ReturnType<typeof buildVad> | undefined;
const rounded=(n:number)=>Number(n.toFixed(4));
const dbfs=(value:number)=>value>0?Number((20*Math.log10(value)).toFixed(1)):null;
type Meter={peakDbfs:number|null;rmsDbfs:number|null};
type Level={startSeconds:number;endSeconds:number;frame?:number;channels:Meter[]}&Meter;
type Span={startSeconds:number;endSeconds:number};

/** The real length in seconds of a local audio file, from ffprobe; null when it cannot be read. */
export async function probeAudioSeconds(file:string):Promise<number|null> {
  try {
  const {stdout}=await exec('ffprobe',[...inputOptions,'-show_entries','format=duration','-of','json',file],{windowsHide:true});
    const seconds=Number((JSON.parse(stdout) as {format?:{duration?:string}}).format?.duration);
    return Number.isFinite(seconds) && seconds>0?seconds:null;
  } catch(error) {
    log.warn('analysis.probe.failed',{file:file.split(/[\/]/).pop()},error);
    return null;
  }
}

export async function analyzeAudio({path,startSeconds,windowSeconds}:z.output<typeof audioWindow>,includeImage=true,frameRate?:number,
  mix?:{file:string;duration:number}) {
  const done=log.time('analysis.window',{path,startSeconds,windowSeconds,includeImage});
  const file=mix?.file ?? await sourcePath(path,'audio-analysis');
  const result=await log.span('analysis.probe',{path},()=>exec('ffprobe',[...inputOptions,'-show_entries','stream=codec_type,channels,duration:format=duration','-of','json',file],{windowsHide:true}));
  const info=JSON.parse(result.stdout) as {streams:{codec_type:string;channels:number;duration?:string}[];format:{duration?:string}};
  const track=info.streams.find(s=>s.codec_type==='audio');
  const duration=mix?.duration ?? (Number(info.format.duration) || Number(track?.duration));
  const seek=mix?0:startSeconds;
  if(!Number.isFinite(duration) || duration<=0 || startSeconds>=duration){log.warn('analysis.refused',{path,startSeconds,reason:'start is outside the media or its length is unknown'});throw Error('Start must be inside a media file with a known duration.');}
  const length=Math.min(windowSeconds,duration-startSeconds),endSeconds=startSeconds+length;
  const levels:Level[]=[],speechIntervals:Span[]=[];
  const common={path,hasAudio:!!track,channelCount:track?.channels ?? 0,channelLevels:[] as Meter[],durationSeconds:duration,startSeconds,endSeconds:rounded(endSeconds),
    nextStartSeconds:endSeconds<duration-0.0001?rounded(endSeconds):null,levels,speechIntervals,attacks:[] as AudioAttack[]};
  if(!track){log.info('analysis.no-audio',{path});done({hasAudio:false});return {...common,nextStartSeconds:null,peakDbfs:null,rmsDbfs:null,image:null};}
  const channels=track.channels;
  const peaks=new Float64Array(channels),powers=new Float64Array(channels),allPeaks=new Float64Array(channels),allPowers=new Float64Array(channels);
  if(!channels || channels>16){log.warn('analysis.refused',{path,channels,reason:'channel count outside 1 to 16'});throw Error('Audio analysis supports 1–16 channels.');}
  const args=[...inputOptions,'-ss',String(seek),'-i',file,'-t',String(length)];
  const pcm=await log.span('analysis.decode',{path,startSeconds,seconds:length,channels},()=>exec('ffmpeg',[...args,'-map','0:a:0','-af','aresample=48000:async=1:first_pts=0,apad','-f','f32le','pipe:1'],
    {windowsHide:true,encoding:'buffer',maxBuffer:Math.ceil((length+1)*sampleRate*channels*4)}));
  const raw=pcm.stdout;
  const count=Math.floor(raw.length/(channels*4));
  const Vad=await (vadClass ??=buildVad()), detector=new Vad(VADMode.AGGRESSIVE,sampleRate);
  const frame=new Int16Array(1440); // WebRTC accepts 30 ms frames at 48 kHz.
  let totalPeak=0,totalPower=0,peak=0,power=0,begin=0,voiceStart=-1,lastVoiceEnd=0;
  const startSample=Math.round(startSeconds*sampleRate);
  let levelFrame=frameRate?Math.floor(startSample*frameRate/sampleRate):0;
  let nextBoundary=frameRate?Math.round((levelFrame+1)*sampleRate/frameRate)-startSample:sampleRate/4;
  if(frameRate && nextBoundary<=0){levelFrame++;nextBoundary=Math.round((levelFrame+1)*sampleRate/frameRate)-startSample;}
  function finishVoice() {
    if(voiceStart>=0 && lastVoiceEnd-voiceStart>=sampleRate*.12)
      speechIntervals.push({startSeconds:rounded(startSeconds+voiceStart/sampleRate),endSeconds:rounded(startSeconds+lastVoiceEnd/sampleRate)});
    voiceStart=-1;
  }
  try {
    for(let i=0;i<count;i++) {
      let mix=0;
      for(let c=0;c<channels;c++) {
        const v=raw.readFloatLE((i*channels+c)*4);
        peak=Math.max(peak,Math.abs(v));power+=v*v;mix+=v;
        peaks[c]=Math.max(peaks[c],Math.abs(v));powers[c]+=v*v;
      }
      frame[i%frame.length]=Math.max(-32768,Math.min(32767,Math.round(mix/channels*32768)));
      if((i+1)%frame.length===0 || i===count-1) {
        const filled=i%frame.length+1;
        if(filled<frame.length)frame.fill(0,filled);
        const voice=detector.processFrame(frame);
        if(voice<0){log.warn('analysis.vad.failed',{path,atSample:i});throw Error('Voice detector could not process audio.');}
        if(voice===1){if(voiceStart<0)voiceStart=i+1-filled;lastVoiceEnd=i+1;}
        else if(i+1-lastVoiceEnd>=sampleRate*.12)finishVoice();
      }
      if(i+1===nextBoundary || i===count-1) {
        const channelMeters=Array.from(peaks,(p,c)=>{
          allPeaks[c]=Math.max(allPeaks[c],p);allPowers[c]+=powers[c];
          return {peakDbfs:dbfs(p),rmsDbfs:dbfs(Math.sqrt(powers[c]/(i+1-begin)))};
        });
        peaks.fill(0);powers.fill(0);
        levels.push({channels:channelMeters,startSeconds:rounded(startSeconds+begin/sampleRate),endSeconds:rounded(startSeconds+(i+1)/sampleRate),
          ...(frameRate?{frame:levelFrame}:{}),peakDbfs:dbfs(peak),rmsDbfs:dbfs(Math.sqrt(power/((i+1-begin)*channels)))});
        totalPeak=Math.max(totalPeak,peak);totalPower+=power;peak=0;power=0;begin=i+1;
        levelFrame++;
        nextBoundary=frameRate?Math.round((levelFrame+1)*sampleRate/frameRate)-startSample:begin+sampleRate/4;
      }
    }
    finishVoice();
  } finally {detector.destroy();}
  const channelLevels=Array.from(allPeaks,(p,c)=>({peakDbfs:dbfs(p),rmsDbfs:dbfs(Math.sqrt(allPowers[c]/count))}));
  const readings={...common,attacks:findAudioAttacks(raw,channels,sampleRate,startSeconds,frameRate),channelLevels,
    peakDbfs:dbfs(totalPeak),rmsDbfs:dbfs(Math.sqrt(totalPower/(count*channels)))};
  if(!includeImage){done({hasAudio:!!track,levels:levels.length,speechIntervals:speechIntervals.length});return {...readings,image:null};}
  // Bound the picture to exactly the same decoded time interval as the numeric readings.
  const graph=`[0:a:0]aresample=48000:async=1:first_pts=0,apad,atrim=duration=${length},asplit[w][s];`+
    '[w]showwavespic=s=640x96:split_channels=1:colors=0xa9cbaa,format=rgb24[wave];'+
    '[s]showspectrumpic=s=640x160:legend=0:start=0:stop=8000:fscale=lin:scale=log:color=intensity,format=rgb24[spectrum];'+
    '[wave][spectrum]vstack[out]';
  const picture=await log.span('analysis.picture',{path,seconds:length},()=>exec('ffmpeg',[...inputOptions,'-ss',String(seek),'-i',file,'-filter_complex',graph,'-map','[out]','-frames:v','1','-c:v','png','-f','image2pipe','pipe:1'],
    {windowsHide:true,encoding:'buffer',maxBuffer:2*1024*1024}));
  done({hasAudio:!!track,levels:levels.length,speechIntervals:speechIntervals.length,image:true});
  return {...readings,image:picture.stdout.toString('base64')};
}
