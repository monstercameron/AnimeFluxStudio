import {roundDb,roundSec} from './audioPrecision';

export type AudioAttack={seconds:number;frame?:number;peakDbfs:number;riseDb:number};

// Compare 5 ms blocks with the preceding 40 ms. First differences help surface
// a short metallic hit or consonant over a sustained bass note.
export function findAudioAttacks(raw:Buffer,channels:number,sampleRate:number,startSeconds:number,fps?:number):AudioAttack[]{
  const hop=Math.round(sampleRate*.005),count=Math.floor(raw.length/(4*channels)),last=new Float64Array(channels);
  const history:number[]=[],hits:AudioAttack[]=[];
  let total=0,high=0,peak=0,historySum=0;
  for(let i=0;i<count;i++){
    for(let c=0;c<channels;c++){
      const v=raw.readFloatLE((i*channels+c)*4),diff=v-last[c];last[c]=v;
      total+=v*v;high+=diff*diff;peak=Math.max(peak,Math.abs(v));
    }
    if((i+1)%hop)continue;
    const energy=Math.sqrt(total/(hop*channels))+.6*Math.sqrt(high/(hop*channels));
    const background=historySum/Math.max(1,history.length),rise=20*Math.log10((energy+.001)/(background+.001));
    if(history.length>=2 && peak>.006 && energy-background>.006 && rise>=5.5){
      const seconds=startSeconds+(i+1-hop)/sampleRate;
      const hit={seconds:roundSec(seconds),peakDbfs:roundDb(20*Math.log10(peak)),riseDb:roundDb(rise),
        ...(fps?{frame:Math.round(seconds*fps)}:{})};
      const prev=hits.at(-1);
      if(!prev || seconds-prev.seconds>=.065)hits.push(hit);
      else if(hit.riseDb>prev.riseDb){prev.riseDb=hit.riseDb;prev.peakDbfs=Math.max(prev.peakDbfs,hit.peakDbfs);}
    }
    history.push(energy);historySum+=energy;
    if(history.length>8)historySum-=history.shift()!;
    total=0;high=0;peak=0;
  }
  return hits.sort((a,b)=>b.riseDb-a.riseDb).slice(0,128).sort((a,b)=>a.seconds-b.seconds);
}
