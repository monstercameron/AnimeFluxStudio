import {memo,useEffect,useMemo,useState} from 'react';
import {trpc} from '../core/sqliteClient';

type PeakData={peaks:number[];rms:number[]};
export type InlineWaveformProps={
  path:string;
  sourceIn:number;
  sourceOut:number;
  length:number;
  loop?:boolean;
  loopOffset?:number;
  bins?:number;
};

const MAX_CACHE=256;
const MAX_CONCURRENT=4;
const EMPTY:PeakData={peaks:[],rms:[]};
const peakCache=new Map<string,Promise<PeakData>>();
const pendingQueue:Array<()=>void>=[];
let activeRequests=0;

function enqueuePeakQuery<T>(run:()=>Promise<T>):Promise<T> {
  return new Promise<T>((resolve,reject)=>{
    const start=()=>{
      activeRequests++;
      run().then(resolve,reject).finally(()=>{
        activeRequests--;
        const next=pendingQueue.shift();
        if(next)next();
      });
    };
    if(activeRequests<MAX_CONCURRENT)start();
    else pendingQueue.push(start);
  });
}

function fetchPeaks(path:string,bins:number,sourceIn:number,sourceOut:number):Promise<PeakData> {
  const key=`${path}|${bins}|${sourceIn.toFixed(4)}|${sourceOut.toFixed(4)}`;
  const cached=peakCache.get(key);
  if(cached){
    // Refresh recency for LRU eviction.
    peakCache.delete(key);
    peakCache.set(key,cached);
    return cached;
  }
  const pending=enqueuePeakQuery(()=>trpc.audioPeaks.query({path,bins,startSeconds:sourceIn,endSeconds:sourceOut}))
    .then(res=>(res.hasAudio && res.peaks.length?{peaks:res.peaks,rms:res.rms}:EMPTY))
    .catch(()=>EMPTY);
  if(peakCache.size>=MAX_CACHE){
    const oldest=peakCache.keys().next().value;
    if(oldest!==undefined)peakCache.delete(oldest);
  }
  peakCache.set(key,pending);
  return pending;
}

function buildPolygon(values:number[],maxHalf:number,minHalf:number):string {
  const n=values.length;
  if(!n)return '';
  const top:string[]=new Array(n);
  const bot:string[]=new Array(n);
  for(let i=0;i<n;i++){
    const x=i===0?0:i===n-1?n:i+0.5;
    const h=Math.max(minHalf,Math.min(maxHalf,values[i]*maxHalf));
    top[i]=`${x},${(50-h).toFixed(1)}`;
    bot[n-1-i]=`${x},${(50+h).toFixed(1)}`;
  }
  return top.join(' ')+' '+bot.join(' ');
}

export const InlineWaveform=memo(function InlineWaveform({
  path,
  sourceIn,
  sourceOut,
  length,
  loop=false,
  loopOffset=0,
  bins=96,
}:InlineWaveformProps) {
  const safeBins=Math.max(16,Math.min(1024,Math.round(bins)));
  const valid=Boolean(path) && Number.isFinite(sourceIn) && Number.isFinite(sourceOut) && sourceOut>sourceIn && Number.isFinite(length) && length>0;
  const [data,setData]=useState<PeakData>(EMPTY);

  useEffect(()=>{
    if(!valid){setData(EMPTY);return;}
    let active=true;
    void fetchPeaks(path,safeBins,sourceIn,sourceOut).then(result=>{
      if(active)setData(result);
    });
    return ()=>{active=false;};
  },[valid,path,safeBins,sourceIn,sourceOut]);

  const shape=useMemo(()=>{
    if(!valid || !data.peaks.length)return null;
    const srcPeaks=data.peaks;
    const srcRms=data.rms;
    const m=srcPeaks.length;
    let maxPeak=0;
    for(let i=0;i<m;i++)if(srcPeaks[i]>maxPeak)maxPeak=srcPeaks[i];
    const scale=maxPeak>0.001?1/Math.max(maxPeak,0.2):0;

    const sourceSpan=sourceOut-sourceIn;
    const tiling=loop && length>sourceSpan;
    const outBins=tiling?Math.min(384,Math.max(m,Math.round(m*(length/sourceSpan)))):m;
    const normPeaks:number[]=new Array(outBins);
    const normRms:number[]=new Array(outBins);
    const offset=loop?loopOffset:0;

    for(let i=0;i<outBins;i++){
      const t=((i+0.5)/outBins)*length;
      const elapsed=loop?(((offset+t)%sourceSpan)+sourceSpan)%sourceSpan:Math.min(sourceSpan,t);
      const idx=Math.min(m-1,Math.max(0,Math.floor((elapsed/sourceSpan)*m)));
      const p=Math.min(1,srcPeaks[idx]*scale);
      const r=Math.min(p,(srcRms[idx] ?? 0)*scale);
      normPeaks[i]=p;
      normRms[i]=r;
    }

    return {
      count:outBins,
      peakPoints:buildPolygon(normPeaks,46,1.2),
      rmsPoints:buildPolygon(normRms,44,0.6),
    };
  },[valid,data,sourceIn,sourceOut,length,loop,loopOffset]);

  if(!shape)return null;

  return (
    <svg
      className="cut-track-wave"
      viewBox={`0 0 ${shape.count} 100`}
      preserveAspectRatio="none"
      aria-hidden="true"
      style={{position:'absolute',inset:0,width:'100%',height:'100%',pointerEvents:'none'}}
    >
      <polygon points={shape.peakPoints} fill="var(--sound-color, var(--celadon))" fillOpacity={0.28}/>
      <polygon points={shape.rmsPoints} fill="var(--sound-color, var(--celadon))" fillOpacity={0.5}/>
    </svg>
  );
});
