import fs from 'node:fs/promises';
import path from 'node:path';
import {layerAnchor,layerFrames,rateFraction,type CutLayer,type Sequence} from '../src/core/sequence';
import {FONTS_DIR} from './fonts';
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
function hexToAssBgr(hex:string) {
  const clean=hex.replace(/^#/,'');
  return clean.slice(4,6)+clean.slice(2,4)+clean.slice(0,2);
}
function escapeAssFilterPath(p:string) {
  return p.replace(/\\/g,'/').replace(/:/g,'\\:').replace(/'/g,"\\'");
}
function assMotionTags(layer:TextLayer,w:number,h:number,clipBefore:number,visDur:number) {
  const anim=layer.animation;
  if(!anim || anim==='none' || anim==='fade')return '';
  const enterMs=Math.round(Math.min(0.45,Math.max(0.18,layer.fadeIn ?? 0.35))*1000);
  const startMs=Math.max(0,Math.round(-clipBefore*1000));
  const endMs=Math.max(startMs+1,startMs+enterMs);
  if(clipBefore*1000>=enterMs)return '';
  if(anim==='blur_in')return `\\blur14\\t(${startMs},${endMs},\\blur0)`;
  if(anim==='tracking_expand') {
    const target=layer.letterSpacing ?? 4;
    const initial=Math.max(-4,target-10);
    return `\\fsp${initial.toFixed(1)}\\t(${startMs},${endMs},\\fsp${target.toFixed(1)})`;
  }
  if(anim==='impact_slam')return `\\fscx132\\fscy132\\t(${startMs},${Math.max(startMs+1,startMs+160)},0.5,\\fscx100\\fscy100)`;
  if(anim==='slide_up') {
    const anchor=layerAnchor(layer);
    const x=anchor.endsWith('left')?Math.round(w*0.07):anchor.endsWith('right')?Math.round(w*0.93):Math.round(w*0.5);
    const y=anchor.startsWith('top')?Math.round(h*0.10):anchor.startsWith('bottom')?Math.round(h*0.90):Math.round(h*0.5);
    const dy=Math.round(h*0.035);
    return `\\move(${x},${y+dy},${x},${y},${startMs},${Math.min(Math.round(visDur*1000),endMs)})`;
  }
  return '';
}
export function textTrack(slices:TextSlice[],w:number,h:number,fps:number) {
  const marginX=Math.round(w*.055),marginY=Math.round(h*.06);
  const defaultOutline=Math.max(1,Number((h*.0025).toFixed(2)));
  const lines=['[Script Info]','ScriptType: v4.00+','PlayResX: '+w,'PlayResY: '+h,'WrapStyle: 0','ScaledBorderAndShadow: yes',
    '[V4+ Styles]','Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Base,Arial,32,&H00FFFFFF,&H00FFFFFF,&H00101010,&H88000000,0,0,0,0,100,100,0,0,1,'+defaultOutline+',0,2,'+marginX+','+marginX+','+marginY+',1',
    'Style: Boxed,Arial,32,&H00FFFFFF,&H00FFFFFF,&H66000000,&H88000000,0,0,0,0,100,100,0,0,3,'+Math.max(8,Math.round(h*.012))+',0,2,'+marginX+','+marginX+','+marginY+',1',
    '[Events]','Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'];
  slices.forEach(({layer,relStart,relEnd,fullDuration,clipBeforeSec},i)=>{
    const bgr=hexToAssBgr(layer.color ?? '#ffffff');
    const size=Math.round((layer.size ?? (layer.kind==='title'?.095:.054))*h);
    const fadeIn=Math.min(layer.fadeIn ?? 0,fullDuration),fadeOut=Math.min(layer.fadeOut ?? 0,fullDuration);
    const visDur=(relEnd-relStart)/fps;
    const fade=assFadeTag(fadeIn,fadeOut,fullDuration,clipBeforeSec,visDur);
    // Keep user copy literal. Separate a typed backslash from ASS control letters.
    const literal=layer.text.replace(/\\/g,'\\\u2060').replace(/[{}]/g,'\\$&').replace(/\r\n?|\n/g,'\\N');
    const bold=layer.bold!==undefined?(layer.bold?1:0):(layer.kind==='title'?1:0);
    const italic=layer.italic?1:0;
    const fontTag=layer.fontFamily?`\\fn${layer.fontFamily.replace(/[\\{}]/g,'')}`:'';
    const spacingTag=layer.letterSpacing!==undefined?`\\fsp${layer.letterSpacing.toFixed(1)}`:'';
    const useBox=(layer.boxOpacity ?? 0)>0;
    const styleName=useBox?'Boxed':'Base';
    let borderTag='';
    if(useBox){
      const boxAlpha=Math.round((1-Math.min(1,Math.max(0,layer.boxOpacity ?? 0.65)))*255).toString(16).padStart(2,'0').toUpperCase();
      const boxBgr=hexToAssBgr(layer.boxColor ?? '#0a0c10');
      borderTag=`\\3c&H${boxBgr}&\\3a&H${boxAlpha}&`;
    }else{
      const outColor=layer.outlineColor?`\\3c&H${hexToAssBgr(layer.outlineColor)}&`:'';
      const outWidth=layer.outlineWidth!==undefined?`\\bord${layer.outlineWidth.toFixed(2)}`:'';
      borderTag=outColor+outWidth;
    }
    const shadowTag=layer.shadowDepth!==undefined?`\\shad${layer.shadowDepth.toFixed(2)}`:'';
    const motion=assMotionTags(layer,w,h,clipBeforeSec,visDur);
    const style='{\\an'+alignments[layerAnchor(layer)]+fontTag+'\\fs'+size+'\\b'+bold+(italic?'\\i1':'')+'\\c&H'+bgr+'&'+spacingTag+borderTag+shadowTag+motion+fade+'}';
    lines.push('Dialogue: '+i+','+assTime(relStart,fps)+','+assTime(relEnd,fps)+','+styleName+',,0,0,0,,'+style+literal);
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
  options?:{skipSubtitles?:boolean},
) {
  let video='v',input=firstMediaInput,serial=0;
  let text:TextSlice[]=[];
  const rate=rateFraction(seq.fps);
  const rangeStart=range?.startFrame ?? 0,rangeEnd=range?.endFrame ?? Infinity;
  const totalLayers=seq.layers.length;
  const hiddenLayers=seq.layers.filter(l=>l.hidden).length;
  const visibleLayers=totalLayers-hiddenLayers;
  log.info('layers.compose',{totalLayers,visibleLayers,hiddenLayers,width:w,height:h,fps:Number(seq.fps.toFixed(3)),startFrame:rangeStart,endFrame:Number.isFinite(rangeEnd)?rangeEnd:null});
  const fontsDirPath=FONTS_DIR();
  const hasFontsDir=await fs.stat(fontsDirPath).then(s=>s.isDirectory(),()=>false);
  const fontsDirOpt=hasFontsDir?`:fontsdir='${escapeAssFilterPath(path.resolve(fontsDirPath))}'`:'';
  async function flushText() {
    if(!text.length)return;
    const name=dir+'/text-'+serial+'.ass',next='layer'+serial++;
    await fs.writeFile(name,textTrack(text,w,h,seq.fps),'utf8');
    filters.push('['+video+"]ass=filename='"+escapeAssFilterPath(name)+"'"+fontsDirOpt+'['+next+']');
    text=[];video=next;
  }
  for(const layer of seq.layers) {
    if(layer.hidden)continue;
    if(options?.skipSubtitles && layer.kind==='subtitle')continue;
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
