import fs from 'node:fs/promises';
import {layerAnchor,layerFrames,type CutLayer,type Sequence} from '../src/core/sequence';

const alignments={'top-left':7,top:8,'top-right':9,center:5,'bottom-left':1,bottom:2,'bottom-right':3};
type TextLayer=Exclude<CutLayer,{kind:'image'}>;

function assTime(frame:number,fps:number) {
  const cs=Math.floor(frame*100/fps);
  return Math.floor(cs/360000)+':'+String(Math.floor(cs/6000)%60).padStart(2,'0')+':'+
    String(Math.floor(cs/100)%60).padStart(2,'0')+'.'+String(cs%100).padStart(2,'0');
}
function textTrack(layers:TextLayer[],w:number,h:number,fps:number) {
  const marginX=Math.round(w*.055),marginY=Math.round(h*.06);
  const lines=['[Script Info]','ScriptType: v4.00+','PlayResX: '+w,'PlayResY: '+h,'WrapStyle: 0','ScaledBorderAndShadow: yes',
    '[V4+ Styles]','Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Base,Arial,32,&H00FFFFFF,&H00FFFFFF,&H00101010,&H88000000,0,0,0,0,100,100,0,0,1,'+Math.max(1,h*.0025)+',0,2,'+marginX+','+marginX+','+marginY+',1',
    '[Events]','Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'];
  layers.forEach((layer,i)=>{
    const range=layerFrames(layer,fps),color=(layer.color ?? '#ffffff').slice(1);
    const bgr=color.slice(4)+color.slice(2,4)+color.slice(0,2);
    const size=Math.round((layer.size ?? (layer.kind==='title'?.095:.054))*h);
    // Keep user copy literal. Separate a typed backslash from ASS control letters.
    const literal=layer.text.replace(/\\/g,'\\\u2060').replace(/[{}]/g,'\\$&').replace(/\r\n?|\n/g,'\\N');
    const style='{\\an'+alignments[layerAnchor(layer)]+'\\fs'+size+'\\b'+(layer.kind==='title'?1:0)+'\\c&H'+bgr+'&}';
    lines.push('Dialogue: '+i+','+assTime(range.start,fps)+','+assTime(range.end,fps)+',Base,,0,0,0,,'+style+literal);
  });
  return lines.join('\n');
}

export async function composeLayers(seq:Sequence,w:number,h:number,dir:string,args:string[],filters:string[],imagePath:(path:string)=>Promise<string>,firstImageInput:number) {
  let video='v',input=firstImageInput,serial=0;
  let text:TextLayer[]=[];
  async function flushText() {
    if(!text.length)return;
    const name=dir+'/text-'+serial+'.ass',next='layer'+serial++;
    await fs.writeFile(name,textTrack(text,w,h,seq.fps),'utf8');
    filters.push('['+video+']ass=filename='+name+'['+next+']');
    text=[];video=next;
  }
  for(const layer of seq.layers) {
    if(layer.kind!=='image'){text.push(layer);continue;}
    await flushText();
    const file=await imagePath(layer.path),pic='pic'+serial,next='layer'+serial++;
    args.push('-protocol_whitelist','file','-format_whitelist','image2,png_pipe,jpeg_pipe,webp_pipe,bmp_pipe,gif,mov,avif','-i',file);
    const scale=layer.scale ?? .25;
    filters.push('['+input+':v:0]trim=end_frame=1,setpts=PTS-STARTPTS,format=rgba,scale='+Math.max(2,Math.round(w*scale))+':'+Math.max(2,Math.round(h*scale))+
      ':force_original_aspect_ratio=decrease,setsar=1,colorchannelmixer=aa='+(layer.opacity ?? 1)+'['+pic+']');
    const anchor=layerAnchor(layer),range=layerFrames(layer,seq.fps);
    const x=anchor.endsWith('left')?'min(W-w,W*0.04)':anchor.endsWith('right')?'max(0,W-w-W*0.04)':'(W-w)/2';
    const y=anchor.startsWith('top')?'min(H-h,H*0.04)':anchor.startsWith('bottom')?'max(0,H-h-H*0.04)':'(H-h)/2';
    filters.push('['+video+']['+pic+']overlay=x=\''+x+'\':y=\''+y+'\':enable=\'between(n,'+range.start+','+(range.end-1)+')\'['+next+']');
    input++;video=next;
  }
  await flushText();
  return video;
}
