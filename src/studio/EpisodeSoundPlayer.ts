import {clipUrl,type Sequence} from '../core/sequence';
import {cueEnvelope,cueSourceAt,mixGains,dialogueRegions,duckGain,type AudioCue,type DuckRegion} from '../core/sequenceAudio';
import {TimelineMix} from './TimelineMix';

type Automation={level:AudioParam;origin:number;scheduledUntil:number};
type Voice=Automation & {node:AudioBufferSourceNode};
type Stream=Automation & {audio:HTMLAudioElement;playing:boolean};
// Short takes use the Web Audio clock so fast hits, subclip loops and overlapping
// lines can start between video frames. Long recordings stream from the library.
export class EpisodeSoundPlayer {
  private buffers=new Map<string,AudioBuffer>();
  private pending=new Map<string,Promise<void>>();
  private failed=new Set<string>();
  private voices=new Map<string,Voice>();
  private streams=new Map<string,Stream>();
  private abort=new AbortController();
  private bytes=0;
  private playhead=0;
  private nextTrim=0;
  private regions:DuckRegion[];
  constructor(private seq:Sequence,private ctx:AudioContext,private mix:TimelineMix,private error:(message:string)=>void){
    this.regions=dialogueRegions(seq.audioCues,seq.buses,seq.ducking);
  }
  private envelope(cue:AudioCue,elapsed:number){
    return cueEnvelope(cue,elapsed)*(cue.role==='music'?duckGain(cue.at+elapsed,this.regions,this.seq.ducking):1);
  }
  private automate(cue:AudioCue,track:Automation,now:number){
    if(!cue.gainPoints?.length && !cue.fadeIn && !cue.fadeOut && !(cue.role==='music' && this.regions.length))return;
    if(track.scheduledUntil>now+.08)return;
    const start=Math.max(now,track.origin,track.scheduledUntil),end=Math.min(track.origin+cue.length,start+.18);
    if(end<=start)return;
    // Schedule between picture frames. Include exact corners for very short attacks and keyframes.
    const sample=(at:number)=>this.envelope(cue,Math.max(0,Math.min(cue.length-1/48000,at-track.origin)));
    const corners=[cue.fadeIn-(cue.fadeWindow?.head ?? 0),cue.length+(cue.fadeWindow?.tail ?? 0)-cue.fadeOut,
      ...(cue.gainPoints ?? []).map(p=>p.at)];
    if(cue.role==='music' && this.seq.ducking){
      for(const r of this.regions){
        if(r.end+this.seq.ducking.release<cue.at+start-track.origin || r.start-this.seq.ducking.attack>cue.at+end-track.origin)continue;
        corners.push(r.start-this.seq.ducking.attack-cue.at,r.start-cue.at,r.end-cue.at,r.end+this.seq.ducking.release-cue.at);
      }
    }
    const times=corners.map(v=>v+track.origin).filter(t=>t>start && t<end);
    for(let t=start+.01;t<end;t+=.01)times.push(t);
    times.push(end);times.sort((a,b)=>a-b);
    track.level.setValueAtTime(sample(start),start);
    for(const t of times)track.level.linearRampToValueAtTime(sample(t),t);
    track.scheduledUntil=end;
  }
  private report(cue:AudioCue) {
    if(this.failed.has(cue.path) || this.abort.signal.aborted)return;
    this.failed.add(cue.path);this.error('Could not play '+cue.label+'. Check its audio file in the Gallery.');
  }
  private preload(cue:AudioCue) {
    const existing=this.pending.get(cue.path);if(existing)return existing;
    const decode=this.decode(cue);this.pending.set(cue.path,decode);return decode;
  }
  private async decode(cue:AudioCue) {
    try{
      const res=await fetch(clipUrl(cue.path),{signal:this.abort.signal});if(!res.ok)throw Error(String(res.status));
      const buffer=await this.ctx.decodeAudioData(await res.arrayBuffer());
      if(this.abort.signal.aborted)return;
      const bytes=buffer.length*buffer.numberOfChannels*4;
      this.buffers.set(cue.path,buffer);this.bytes+=bytes;this.trimCache(true);
    }catch{this.report(cue);}finally{this.pending.delete(cue.path);}
  }
  private trimCache(force=false){
    const limit=64*1024*1024;
    if(this.bytes<=limit || (!force && this.playhead<this.nextTrim))return;
    // Active voices already retain their buffers. Evicting them here causes a new fetch
    // on every update and interrupts takes, especially in a layered impact or chorus.
    const needed=new Set<string>();this.nextTrim=Infinity;
    for(const cue of this.seq.audioCues){
      if(cue.at<=this.playhead+1.5 && cue.at+cue.length>this.playhead){
        const gains=mixGains(this.seq,this.seq.buses,cue.role,cue);
        if(gains[0] || gains[1]){needed.add(cue.path);this.nextTrim=Math.min(this.nextTrim,cue.at+cue.length);}
      }
    }
    for(const [path,buffer] of this.buffers){
      if(needed.has(path))continue;
      this.buffers.delete(path);this.bytes-=buffer.length*buffer.numberOfChannels*4;
      if(this.bytes<=limit)break;
    }
  }
  private stop(id:string) {
    const v=this.voices.get(id);
    if(v){v.node.stop();this.mix.remove(v.node);this.voices.delete(id);}
    const stream=this.streams.get(id);
    if(stream){stream.audio.onerror=null;stream.audio.pause();this.mix.remove(stream.audio);stream.audio.removeAttribute('src');stream.audio.load();this.streams.delete(id);}
  }
  pause(){for(const id of [...this.voices.keys(),...this.streams.keys()])this.stop(id);}
  private getStream(cue:AudioCue,elapsed:number,gains:readonly [number,number]) {
    let stream=this.streams.get(cue.id);
    if(!stream){
      const audio=new Audio();audio.preload='auto';audio.onerror=()=>this.report(cue);audio.src=clipUrl(cue.path);
      stream={audio,level:this.mix.connect(audio,gains),playing:false,origin:this.ctx.currentTime-elapsed,scheduledUntil:0};this.streams.set(cue.id,stream);
    }
    return stream;
  }
  async prime(time:number){
    this.pause();this.playhead=time;this.trimCache(true);
    const cues=this.seq.audioCues.filter(c=>c.at<=time+.25 && c.at+c.length>time && !this.failed.has(c.path));
    await Promise.all(cues.map(async cue=>{
      const gains=mixGains(this.seq,this.seq.buses,cue.role,cue);
      if(!gains[0] && !gains[1])return;
      if(cue.sourceDuration<=45){
        if(!this.buffers.has(cue.path))await this.preload(cue);
        return;
      }
      const elapsed=time-cue.at,{audio}=this.getStream(cue,elapsed,gains),target=cueSourceAt(cue,Math.max(0,elapsed));
      await new Promise<void>(resolve=>{
        const events=['loadedmetadata','loadeddata','canplay','seeked','error','emptied'];
        const done=()=>{clearTimeout(timer);for(const event of events)audio.removeEventListener(event,check);this.abort.signal.removeEventListener('abort',done);resolve();};
        const check=()=>{
          if(this.abort.signal.aborted || audio.error || this.streams.get(cue.id)?.audio!==audio){done();return;}
          if(!audio.readyState || audio.seeking)return;
          if(Math.abs(audio.currentTime-target)>.004){audio.currentTime=target;return;}
          if(audio.readyState>=2)done();
        };
        const timer=window.setTimeout(done,4000);
        for(const event of events)audio.addEventListener(event,check);
        this.abort.signal.addEventListener('abort',done,{once:true});check();
      });
    }));
  }
  private stream(cue:AudioCue,elapsed:number,gains:readonly [number,number]) {
    const stream=this.getStream(cue,elapsed,gains);
    const {audio,level}=stream;
    if(audio.readyState<1 || elapsed<0)return;
    const target=cueSourceAt(cue,elapsed);
    if(!audio.seeking && (Math.abs(audio.currentTime-target)>.09 || audio.currentTime>=cue.sourceOut))audio.currentTime=target;
    const now=this.ctx.currentTime,origin=now-elapsed;
    if(Math.abs(stream.origin-origin)>.07){level.cancelScheduledValues(now);stream.scheduledUntil=0;stream.origin=origin;}
    this.automate(cue,stream,now);
    if(audio.paused && !stream.playing){
      stream.playing=true;const active=stream;
      void audio.play().catch(e=>{if(e.name!=='AbortError' && this.streams.has(cue.id))this.report(cue);}).finally(()=>active.playing=false);
    }
  }
  update(time:number,playing:boolean) {
    this.playhead=time;this.trimCache();
    const active=new Set<string>(),now=this.ctx.currentTime;
    for(const cue of this.seq.audioCues){
      const elapsed=time-cue.at;
      if(elapsed>=cue.length || elapsed < -1.5 || this.failed.has(cue.path))continue;
      const gains=mixGains(this.seq,this.seq.buses,cue.role,cue);
      if(!gains[0] && !gains[1])continue;
      if(cue.sourceDuration>45){
        if(playing){active.add(cue.id);this.stream(cue,elapsed,gains);}
        continue;
      }
      const buffer=this.buffers.get(cue.path);
      if(!buffer){if(this.pending.size<4)void this.preload(cue);continue;}
      if(!playing || elapsed < -.3)continue;
      active.add(cue.id);
      let voice=this.voices.get(cue.id);
      const origin=now-elapsed;
      if(voice && Math.abs(origin-voice.origin)>.070){this.stop(cue.id);voice=undefined;}
      if(!voice){
        const node=this.ctx.createBufferSource();node.buffer=buffer;node.loop=cue.loop;
        node.loopStart=cue.sourceIn;node.loopEnd=cue.sourceOut;
        const level=this.mix.connect(node,gains),offset=Math.max(0,elapsed),when=Math.max(now,origin);
        level.value=this.envelope(cue,offset);
        node.start(when,cueSourceAt(cue,offset));node.stop(origin+cue.length);
        voice={node,level,origin,scheduledUntil:0};this.voices.set(cue.id,voice);
      }
      this.automate(cue,voice,now);
    }
    for(const id of [...this.voices.keys(),...this.streams.keys()])if(!active.has(id))this.stop(id);
  }
  close(){this.abort.abort();this.pause();this.buffers.clear();}
}
