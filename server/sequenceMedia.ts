import path from 'node:path';
import fs from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {assetFormat} from '../src/core/gallery';
import {clipName} from '../src/core/sequence';

export const videoInput=['-protocol_whitelist','file','-format_whitelist','mov,matroska,webm'];
export const audioInput=['-protocol_whitelist','file','-format_whitelist','mov,matroska,webm,wav,mp3,ogg,flac,aac'];
type Mode='video'|'audio'|'audio-analysis'|'image';
export async function sourcePath(relative:string,mode:Mode='video') {
  const [root,...parts]=relative.split('/');
  const kind=assetFormat(clipName(relative))?.kind;
  const preview=mode==='audio-analysis' && root==='exports' && parts.length===2 && parts[0]==='.cut-preview';
  const permitted=mode==='audio-analysis'?kind==='video' || kind==='audio':mode===kind;
  if(!permitted || !['assets','exports'].includes(root) || !parts.length ||
    parts.some((p,i)=>!p || (p.startsWith('.') && !(preview && i===0)) || /[\\:\0]/.test(p)))throw Error('Choose a supported media path from the studio Gallery.');
  const base=path.resolve(root),real=await fs.realpath(path.join(base,...parts)).catch(()=>{throw Error('Missing media: '+relative);});
  const within=path.relative(base,real);
  if(within==='..' || within.startsWith('..'+path.sep) || path.isAbsolute(within))throw Error('Media is outside the studio library.');
  return real;
}
const exec=promisify(execFile);
export async function probeMedia(file:string,type:'video'|'audio'='video') {
  const {stdout}=await exec('ffprobe',['-v','error',...(type==='audio'?audioInput:videoInput),'-show_entries','stream=codec_type,duration,channels,color_range,color_space,color_transfer,color_primaries:format=duration','-of','json',file],{windowsHide:true});
  const data=JSON.parse(stdout) as {streams:{codec_type:string;duration?:string;channels?:number;color_range?:string;color_space?:string;color_transfer?:string;color_primaries?:string}[];format:{duration?:string}};
  const stream=data.streams.find(s=>s.codec_type===type),duration=Number(stream?.duration) || Number(data.format.duration);
  if(!stream || !Number.isFinite(duration) || duration<=0)throw Error('This file has no readable '+type+' track.');
  const audio=data.streams.find(s=>s.codec_type==='audio');
  return {duration,audio:!!audio,channels:audio?.channels ?? 0,range:stream.color_range,space:stream.color_space,transfer:stream.color_transfer,primaries:stream.color_primaries};
}
export async function inspectAudio(relative:string) {
  return probeMedia(await sourcePath(relative,'audio'),'audio');
}
