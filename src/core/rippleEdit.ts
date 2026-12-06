import {clipFrames,layerFrames,markerFrame,markerEndFrame,splitClip,syncDialogueCaptions,type CutClip,type CutLayer,type Sequence} from './sequence';
import {sampleRate,samples,trimCue,type AudioCue} from './sequenceAudio';

/** Remove [first,end) from the program clock and close the gap on all tracks. */
export function rippleDelete(seq:Sequence,first:number,end:number):Sequence{
  const total=seq.clips.reduce((count,c)=>count+clipFrames(c,seq.fps),0);
  if(!Number.isInteger(first) || !Number.isInteger(end) || first<0 || end<=first || end>total)throw Error('Choose a nonempty frame range inside the episode.');
  let position=0;
  const clips:CutClip[]=[];
  for(const c of seq.clips){
    const n=clipFrames(c,seq.fps),stop=position+n;
    if(stop<=first || position>=end)clips.push(c);
    else{
      if(position<first)clips.push(splitClip(c,first-position,seq.fps)[0]);
      if(stop>end){
        const right=splitClip(c,end-position,seq.fps)[1];
        clips.push(position>=first?{...right,id:c.id}:right);
      }
    }
    position=stop;
  }
  const a=samples(first/seq.fps),b=samples(end/seq.fps),delta=(end-first)/seq.fps;
  const audioCues:AudioCue[]=[],rightIds=new Map<string,string>();
  for(const cue of seq.audioCues){
    const start=samples(cue.at),stop=start+samples(cue.length);
    if(stop<=a)audioCues.push(cue);
    else if(start>=b)audioCues.push({...cue,at:(start-(b-a))/sampleRate});
    else{
      if(start<a)audioCues.push(trimCue(cue,0,(a-start)/sampleRate));
      if(stop>b){
        const right=trimCue(cue,(b-start)/sampleRate,cue.length);
        right.at=a/sampleRate;
        if(start<a){right.id=crypto.randomUUID();rightIds.set(cue.id,right.id);}
        audioCues.push(right);
      }
    }
  }
  const layers:CutLayer[]=[];
  for(const layer of seq.layers){
    if(layer.kind==='subtitle' && layer.cueId){
      layers.push(layer);
      const next=rightIds.get(layer.cueId);
      if(next)layers.push({...layer,id:crypto.randomUUID(),cueId:next});
      continue;
    }
    const f=layerFrames(layer,seq.fps);
    if(f.end<=first)layers.push(layer);
    else if(f.start>=end)layers.push({...layer,start:Math.max(0,layer.start-delta),end:layer.end-delta});
    else if(f.start<first || f.end>end){
      layers.push({...layer,start:f.start<first?layer.start:first/seq.fps,end:f.end>end?layer.end-delta:first/seq.fps});
    }
  }
  const markers=seq.markers.flatMap(m=>{
    const frame=markerFrame(m,seq.fps);
    if(m.note?.duration){
      const stop=markerEndFrame(m,seq.fps);
      if(stop<=first || frame>=end)return [frame>=end?{...m,seconds:Math.max(0,m.seconds-delta)}:m];
      const kept=Math.max(0,first-frame)+Math.max(0,stop-end);
      return kept?[{...m,seconds:Math.min(frame,first)/seq.fps,note:{...m.note,duration:kept/seq.fps}}]:[];
    }
    return frame<first?[m]:frame<end?[]:[{...m,seconds:Math.max(0,m.seconds-delta)}];
  });
  return syncDialogueCaptions({...seq,clips,audioCues,layers,markers});
}
