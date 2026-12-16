import {clipFrames,layerFrames,markerEndFrame,type Sequence} from '../src/core/sequence';
import {cueProblem} from '../src/core/sequenceAudio';
import {probeMedia,sourcePath} from './sequenceMedia';

type Issue={severity:'error'|'warning';type:string;id?:string;path?:string;message:string};
export async function preflightEpisode(s:Sequence) {
  const totalFrames=s.clips.reduce((n,c)=>n+clipFrames(c,s.fps),0),end=totalFrames/s.fps,issues:Issue[]=[];
  const files=new Map<string,'video'|'audio'|'image'>(),durations=new Map<string,number>();
  for(const c of s.clips)files.set(c.path,'video');
  for(const c of s.audioCues)files.set(c.path,'audio');
  for(const l of s.layers)if(l.kind==='image' || l.kind==='video')files.set(l.path,l.kind);
  const queue=[...files];
  async function inspect(){
    for(let entry=queue.pop();entry;entry=queue.pop()){
      const [path,type]=entry;
      try{const file=await sourcePath(path,type);if(type!=='image')durations.set(path,(await probeMedia(file,type)).duration);}
      catch(e){issues.push({severity:'error',type:'offline_media',path,message:e instanceof Error?e.message:String(e)});}
    }
  }
  await Promise.all(Array.from({length:Math.min(4,queue.length)},inspect));
  if(!totalFrames)issues.push({severity:'error',type:'empty_picture',message:'Add picture before exporting the episode.'});
  for(const c of s.clips){
    if(c.start>=c.end || c.end>(durations.get(c.path) ?? Infinity)+.002)issues.push({severity:'error',type:'picture_trim',id:c.id,path:c.path,message:'Source in and out must fit the current video.'});
  }
  for(const c of s.audioCues){
    const problem=cueProblem(c);
    if(problem || c.sourceOut>(durations.get(c.path) ?? Infinity)+1/48000)issues.push({severity:'error',type:'sound_trim',id:c.id,path:c.path,message:problem ?? 'Saved source range exceeds the current file.'});
    if(c.at+c.length>end+.00001)issues.push({severity:'warning',type:'sound_beyond_picture',id:c.id,message:c.label+' extends beyond the episode output.'});
  }
  for(const l of s.layers)if(layerFrames(l,s.fps).end>totalFrames)issues.push({severity:'warning',type:'layer_beyond_picture',id:l.id,message:'Graphics or captions extend beyond picture.'});
  for(const m of s.markers)if(markerEndFrame(m,s.fps)>totalFrames)issues.push({severity:'warning',type:'marker_beyond_picture',id:m.id,message:m.label+' extends outside the episode.'});
  return {ready:!issues.some(i=>i.severity==='error'),totalFrames,durationSeconds:end,mediaFiles:files.size,issues};
}
