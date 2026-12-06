import {clipFrames,markerFrame,markerEndFrame,noteSchema,type CutMarker,type Sequence} from './sequence';
import type {z} from 'zod';

type Note=z.infer<typeof noteSchema>;
export function makeReviewNote(seq:Sequence,frame:number,endFrame:number|undefined,area:Note['area'],text:string):CutMarker{
  const total=seq.clips.reduce((n,c)=>n+clipFrames(c,seq.fps),0);
  if(!Number.isInteger(frame) || frame<0 || frame>=total)throw Error('Choose a review frame inside the cut.');
  if(endFrame!==undefined && (!Number.isInteger(endFrame) || endFrame<=frame || endFrame>total))throw Error('Choose an exclusive end frame inside the cut.');
  const note=noteSchema.parse({text,area,status:'open',duration:endFrame===undefined?undefined:(endFrame-frame)/seq.fps});
  return {id:crypto.randomUUID(),seconds:frame/seq.fps,label:note.text.slice(0,80),note};
}
export function reviseReviewNote(marker:CutMarker,patch:Partial<Pick<Note,'status'|'resolution'|'area'|'text'>>):CutMarker{
  if(!marker.note)throw Error('Select a review note.');
  const note=noteSchema.parse({...marker.note,...patch});
  if(note.status==='open'){
    if(patch.resolution?.trim())throw Error('Resolve the note to record a resolution.');
    delete note.resolution;
  }
  return {...marker,label:patch.text===undefined?marker.label:note.text.slice(0,80),note};
}
export function reviewNotes(seq:Sequence){
  return seq.markers.filter(m=>m.note).map(m=>({id:m.id,...m.note!,startFrame:markerFrame(m,seq.fps),endFrame:markerEndFrame(m,seq.fps)}))
    .sort((a,b)=>a.startFrame-b.startFrame);
}
