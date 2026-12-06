import {layerFrames,type CutLayer} from './sequence';

export type CaptionImportMode='append'|'replace_unlinked';
function timestamp(seconds:number,separator:string){
  const ms=Math.round(seconds*1000),pad=(v:number,n:number)=>String(v).padStart(n,'0');
  return pad(Math.floor(ms/3600000),2)+':'+pad(Math.floor(ms/60000)%60,2)+':'+pad(Math.floor(ms/1000)%60,2)+separator+pad(ms%1000,3);
}
export function captionDocument(layers:CutLayer[],fps:number,total:number,vtt:boolean){
  const captions=layers.filter(l=>l.kind==='subtitle').map(l=>({...layerFrames(l,fps),text:l.text}))
    .filter(c=>c.start<total).sort((a,b)=>a.start-b.start);
  const sep=vtt?'.':',';
  const blocks=captions.map((c,i)=>{
    const text=c.text.replace(/\r\n?/g,'\n').replace(/\n\s*\n/g,'\n');
    const safe=vtt?text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'):text;
    return (i+1)+'\n'+timestamp(c.start/fps,sep)+' --> '+timestamp(Math.min(c.end,total)/fps,sep)+'\n'+safe;
  });
  return (vtt?'WEBVTT\n\n':'')+blocks.join('\n\n')+'\n';
}
function cueTime(text:string){
  const m=/^(?:(\d+):)?([0-5]?\d):([0-5]\d)[,.](\d{3})$/.exec(text);
  if(!m)return NaN;
  return Number(m[1] ?? 0)*3600+Number(m[2])*60+Number(m[3])+Number(m[4])/1000;
}
function captionWords(text:string,vtt:boolean){
  const plain=text.replace(/<\/?(?:b|i|u|font)(?:\s[^>]*)?>/gi,'');
  if(!vtt)return plain.trim();
  return plain.replace(/<v\s+([^>]+)>/gi,(_,name:string)=>name.trim()+': ')
    .replace(/<\/?(?:v|c|lang|ruby|rt)(?:[.\s][^>]*)?>/gi,'').replace(/<[^<>]+>/g,tag=>Number.isFinite(cueTime(tag.slice(1,-1)))?'':tag)
    .replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g,(_,entity:string)=>({amp:'&',lt:'<',gt:'>',nbsp:'\u00a0',lrm:'\u200e',rlm:'\u200f'}[entity] ?? '')).trim();
}
export function importCaptions(layers:CutLayer[],fps:number,total:number,content:string,mode:CaptionImportMode='append',offsetSeconds=0){
  if(content.length>2*1024*1024 || !Number.isFinite(offsetSeconds))throw Error('Choose a caption document under 2 MiB and a finite time offset.');
  const blocks=content.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim().split(/\n[ \t]*\n+/);
  const vtt=/^WEBVTT(?:[ \t\n]|$)/.test(blocks[0]);
  if(vtt)blocks.shift();
  const incoming:CutLayer[]=[];
  const key=(start:number,end:number,text:string)=>JSON.stringify([start,end,text]);
  const layerKey=(l:Extract<CutLayer,{kind:'subtitle'}>)=>{const f=layerFrames(l,fps);return key(f.start,f.end,l.text);};
  const known=new Set(layers.flatMap(l=>l.kind==='subtitle'?[layerKey(l)]:[])),wanted=new Set<string>();
  let added=0,duplicates=0,outsidePicture=0,skippedBeforeZero=0,parsed=0;
  for(const [i,block] of blocks.entries()){
    if(vtt && /^(?:NOTE(?:\s|$)|STYLE(?:\n|$)|REGION(?:\n|$))/.test(block))continue;
    const lines=block.split('\n');
    const timingIndex=lines[0].includes('-->')?0:1;
    const timing=/^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/.exec(lines[timingIndex]?.trim() ?? '');
    if(!timing)throw Error('Missing caption timing in block '+(i+1)+'.');
    const from=cueTime(timing[1]),to=cueTime(timing[2]),text=captionWords(lines.slice(timingIndex+1).join('\n'),vtt);
    if(!Number.isFinite(from) || !Number.isFinite(to) || to<=from)throw Error('Invalid caption time range in block '+(i+1)+'.');
    if(!text || text.length>4000)throw Error('Caption '+(i+1)+' must contain 1–4000 characters.');
    parsed++;
    if(to+offsetSeconds<=0){skippedBeforeZero++;continue;}
    const start=Math.max(0,Math.round((from+offsetSeconds)*fps)),end=Math.max(start+1,Math.round((to+offsetSeconds)*fps));
    const id=key(start,end,text);
    wanted.add(id);
    if(known.has(id)){duplicates++;continue;}
    known.add(id);added++;
    if(start>=total || end>total)outsidePicture++;
    incoming.push({kind:'subtitle',id:crypto.randomUUID(),start:start/fps,end:end/fps,text});
  }
  if(!parsed || parsed===skippedBeforeZero)throw Error('The document has no captions on or after the timeline start.');
  const retained=mode==='append'?layers:layers.filter(l=>l.kind!=='subtitle' || !!l.cueId || wanted.has(layerKey(l)));
  return {layers:[...retained,...incoming],added,duplicates,outsidePicture,skippedBeforeZero,removed:layers.length-retained.length};
}
