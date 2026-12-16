import fs from 'node:fs/promises';
import {layerAnchor,layerFrames,rateFraction,type CutLayer,type Sequence} from '../src/core/sequence';
import {createLogger} from './logger';
import {videoInput} from './sequenceMedia';

const log=createLogger('sequence-layers');

const alignments={'top-left':7,top:8,'top-right':9,center:5,'bottom-left':1,bottom:2,'bottom-right':3};
type TextLayer=Extract<CutLayer,{kind:'title'|'subtitle'}>;
type TextSlice={layer:TextLayer;relStart:number;relEnd:number;fullDuration:number;clipBeforeSec:number};

function assTime(frame:number,fps:number) {
  const cs=Math.floor(frame*100/fps);
  return Math.floor(cs/360000)+':'+String(Math.floor(cs/6000)%60).padStart(2,'0')+':'+
    String(Math.floor(cs/100)%60).padStart(2,'0')+'.'+String(cs%100).padStart(2,'0');
}
function assFadeTag(fadeIn:number,fadeOut:number,fullDur:number,clipBefore:number,visDur:number) {
  if(fadeIn<=0 && fadeOut<=0)return '';
  if(clipBefore<=1e-6 && clipBefore+visDur>=fullDur-1e-6) {
    return '\\fad('+Math.round(fadeIn*1000)+','+Math.round(fadeOut*1000)+')';
  }
  const opacityAt=(t:number)=>{
    const inO=fadeIn>0?Math.min(1,Math.max(0,t/fadeIn)):1;
    const outO=fadeOut>0?Math.min(1,Math.max(0,(fullDur-t)/fadeOut)):1;
    return Math.min(inO,outO);
  };
  const a1=Math.round((1-opacityAt(clipBefore))*255);
  const a3=Math.round((1-opacityAt(clipBefore+visDur))*255);
  const t2=Math.round(Math.max(0,Math.min(visDur,fadeIn-clipBefore))*1000);
  const t3=Math.round(Math.max(t2,Math.min(visDur,fullDur-fadeOut-clipBefore))*1000);
  return '\\fade('+a1+',0,'+a3+',0,'+t2+','+t3+','+Math.round(visDur*1000)+')';
}
export function textTrack(slices:TextSlice[],w:number,h:number,fps:number) {
  const marginX=Math.round(w*.055),marginY=Math.round(h*.06);
  const lines=['[Script Info]','ScriptType: v4.00+','PlayResX: '+w,'PlayResY: '+h,'WrapStyle: 0','ScaledBorderAndShadow: yes',
    '[V4+ Styles]','Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Base,Arial,32,&H00FFFFFF,&H00FFFFFF,&H00101010,&H88000000,0,0,0,0,100,100,0,0,1,'+Math.max(1,h*.0025)+',0,2,'+marginX+','+marginX+','+marginY+',1',
    '[Events]','Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'];
  slices.forEach(({layer,relStart,relEnd,fullDuration,clipBeforeSec},i)=>{
    const color=(layer.color ?? '#ffffff').slice(1);
    const bgr=color.slice(4)+color.slice(2,4)+color.slice(0,2);
    const size=Math.round((layer.size ?? (layer.kind==='title'?.095:.054))*h);
    const fadeIn=Math.min(layer.fadeIn ?? 0,fullDuration),fadeOut=Math.min(layer.fadeOut ?? 0,fullDuration);
    const fade=assFadeTag(fadeIn,fadeOut,fullDuration,clipBeforeSec,(relEnd-relStart)/fps);
    // Keep user copy literal. Separate a typed backslash from ASS control letters.
    const literal=layer.text.replace(/\\/g,'\\\u2060').replace(/[{}]/g,'\\$&').replace(/\r\n?|\n/g,'\\N');
    const style='{\\an'+alignments[layerAnchor(layer)]+'\\fs'+size+'\\b'+(layer.kind==='title'?1:0)+'\\c&H'+bgr+'&'+fade+'}';
    lines.push('Dialogue: '+i+','+assTime(relStart,fps)+','+assTime(relEnd,fps)+',Base,,0,0,0,,'+style+literal);
  });
  return lines.join('\n');
}

export async function composeLayers(
  seq:Sequence,
  w:number,
  h:number,
  dir:string,
  args:string[],
  filters:string[],
  resolveMedia:(path:string,kind:'image'|'video')=>Promise<string>,
  firstMediaInput:number,
  range?:{startFrame:number;endFrame:number},
) {
  let video='v',input=firstMediaInput,serial=0;
  let text:TextSlice[]=[];
  const rate=rateFraction(seq.fps);
  const rangeStart=range?.startFrame ?? 0,rangeEnd=range?.endFrame ?? Infinity;
  const totalLayers=seq.layers.length;
  const hiddenLayers=seq.layers.filter(l=>l.hidden).length;
  const visibleLayers=totalLayers-hiddenLayers;
  log.info('layers.compose',{totalLayers,visibleLayers,hiddenLayers,width:w,height:h,fps:Number(seq.fps.toFixed(3)),startFrame:rangeStart,endFrame:Number.isFinite(rangeEnd)?rangeEnd:null});
  async function flushText() {
    if(!text.length)return;
    const name=dir+'/text-'+serial+'.ass',next='layer'+serial++;
    await fs.writeFile(name,textTrack(text,w,h,seq.fps),'utf8');
    filters.push('['+video+']ass=filename='+name.replace(/\\/g,'/')+'['+next+']');
    text=[];video=next;
  }
  for(const layer of seq.layers) {
    if(layer.hidden)continue;
    const full=layerFrames(layer,seq.fps);
    const visStart=Math.max(rangeStart,full.start),visEnd=Math.min(rangeEnd,full.end);
    if(visEnd<=visStart)continue;
    const relStart=visStart-rangeStart,relEnd=visEnd-rangeStart;
    const fullDuration=(full.end-full.start)/seq.fps;
    const clipBeforeSec=(visStart-full.start)/seq.fps;
    if(layer.kind==='title' || layer.kind==='subtitle'){
      text.push({layer,relStart,relEnd,fullDuration,clipBeforeSec});
      continue;
    }
    await flushText();
    const visFrames=relEnd-relStart,visDur=visFrames/seq.fps;
    const scale=layer.scale ?? (layer.kind==='video'?1:.25);
    const mw=Math.max(2,Math.round(w*scale)),mh=Math.max(2,Math.round(h*scale));
    const opacity=layer.opacity ?? 1;
    const fadeIn=Math.min(layer.fadeIn ?? 0,fullDuration),fadeOut=Math.min(layer.fadeOut ?? 0,fullDuration);
    const hasFade=fadeIn>0 || fadeOut>0;
    const blend=layer.blend ?? 'normal';
    const anchor=layerAnchor(layer);
    const x=anchor.endsWith('left')?'min(W-w,W*0.04)':anchor.endsWith('right')?'max(0,W-w-W*0.04)':'(W-w)/2';
    const y=anchor.startsWith('top')?'min(H-h,H*0.04)':anchor.startsWith('bottom')?'max(0,H-h-H*0.04)':'(H-h)/2';
    const pic='pic'+serial,next='layer'+serial++;
    const fadeParts:string[]=[];
    if(fadeIn>0)fadeParts.push('fade=t=in:st=0:d='+fadeIn.toFixed(6)+':alpha=1');
    if(fadeOut>0)fadeParts.push('fade=t=out:st='+Math.max(0,fullDuration-fadeOut).toFixed(6)+':d='+fadeOut.toFixed(6)+':alpha=1');
    const fadeChain=fadeParts.length?','+fadeParts.join(','):'';
    const shiftPts=',setpts=N/('+seq.fps+'*TB)+'+(relStart/seq.fps).toFixed(6)+'/TB';
    if(layer.kind==='image'){
      const file=await resolveMedia(layer.path,'image');
      args.push('-protocol_whitelist','file','-format_whitelist','image2,png_pipe,jpeg_pipe,webp_pipe,bmp_pipe,gif,mov,avif','-i',file);
      if(!hasFade && blend==='normal'){
        filters.push('['+input+':v:0]trim=end_frame=1,setpts=PTS-STARTPTS,format=rgba,scale='+mw+':'+mh+
          ':force_original_aspect_ratio=decrease,setsar=1,colorchannelmixer=aa='+opacity+'['+pic+']');
        filters.push('['+video+']['+pic+']overlay=x=\''+x+'\':y=\''+y+'\':enable=\'between(n,'+relStart+','+(relEnd-1)+')\'['+next+']');
        input++;video=next;
        continue;
      }
      filters.push('['+input+':v:0]trim=end_frame=1,setpts=PTS-STARTPTS,loop=loop='+Math.max(0,visFrames-1)+
        ':size=1:start=0,setpts=N/('+seq.fps+'*TB)+'+clipBeforeSec.toFixed(6)+'/TB,format=rgba,scale='+mw+':'+mh+
        ':force_original_aspect_ratio=decrease,setsar=1,colorchannelmixer=aa='+opacity+fadeChain+shiftPts+'['+pic+']');
    }else{
      const file=await resolveMedia(layer.path,'video');
      const effectiveStart=(layer.sourceStart ?? 0)+clipBeforeSec;
      let src:string;
      if(layer.loop){
        args.push(...videoInput,'-stream_loop','-1','-i',file);
        const startFrame=Math.round(effectiveStart*seq.fps);
        src='['+input+':v:0]fps='+rate+',trim=start_frame='+startFrame+':end_frame='+(startFrame+visFrames)+
          ',setpts=N/('+seq.fps+'*TB)+'+clipBeforeSec.toFixed(6)+'/TB';
      }else{
        const seek=Math.max(0,Math.floor(effectiveStart)-1);
        const skipFrames=Math.round((effectiveStart-seek)*seq.fps);
        args.push(...videoInput,'-ss',String(seek),'-t',String((effectiveStart-seek)+visDur+1),'-i',file);
        src='['+input+':v:0]setpts=PTS-STARTPTS,fps='+rate+',trim=start_frame='+skipFrames+':end_frame='+(skipFrames+visFrames)+
          ',setpts=N/('+seq.fps+'*TB)+'+clipBeforeSec.toFixed(6)+'/TB';
      }
      filters.push(src+',format=rgba,scale='+mw+':'+mh+
        ':force_original_aspect_ratio=decrease,setsar=1,colorchannelmixer=aa='+opacity+fadeChain+shiftPts+'['+pic+']');
    }
    if(blend==='normal'){
      filters.push('['+video+']['+pic+']overlay=x=\''+x+'\':y=\''+y+'\':eof_action=pass:enable=\'between(n,'+relStart+','+(relEnd-1)+')\'['+next+']');
    }else{
      const bgColor=blend==='multiply'?'white':'black';
      const blendMode=blend==='add'?'addition':blend;
      const bg='lbg'+serial,fg='lfg'+serial,vrgb='lvrgb'+serial;
      filters.push('color=c='+bgColor+':s='+w+'x'+h+':r='+rate+',trim=end_frame='+visFrames+
        ',setpts=N/('+seq.fps+'*TB)+'+(relStart/seq.fps).toFixed(6)+'/TB,format=rgb24['+bg+']');
      filters.push('['+bg+']['+pic+']overlay=x=\''+x+'\':y=\''+y+'\':eof_action=pass:format=rgb['+fg+']');
      filters.push('['+video+']format=rgb24['+vrgb+']');
      filters.push('['+vrgb+']['+fg+']blend=all_mode='+blendMode+':eof_action=pass:enable=\'between(n,'+relStart+','+(relEnd-1)+')\',format=yuv420p['+next+']');
    }
    input++;video=next;
  }
  await flushText();
  return video;
}
