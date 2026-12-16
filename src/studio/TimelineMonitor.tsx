import {useLayoutEffect,useRef,useState} from 'react';
import {TimelineMix} from './TimelineMix';
import {EpisodeSoundPlayer} from './EpisodeSoundPlayer';
import {browserReview,reviewSource} from './ReviewVideo';
import {mixGains} from '../core/sequenceAudio';
import {hasGrade,type Adjustments} from '../core/outputControls';
import {clipAtFrame,clipFrames,clipName,clipUrl,formats,layerAnchor,layerFrames,type CutClip,type Sequence} from '../core/sequence';

export type Transport={frame:number;playing:boolean;until?:number};
type Callbacks={onFrame:(frame:number)=>void;onStop:()=>void;onError:(message:string)=>void};
type Media={video:HTMLVideoElement;picture:HTMLCanvasElement;painted:number;target:number;review:'checking'|'original'|'pending'|'proxy'|'failed';awaitingSource?:boolean};

function grade(ctx:CanvasRenderingContext2D,a:Adjustments) {
  if(!hasGrade(a))return;
  const data=ctx.getImageData(0,0,ctx.canvas.width,ctx.canvas.height),p=data.data;
  const c=a.contrast ?? 1,offset=(1-c)*127.5+(a.brightness ?? 0)*255,s=a.saturation ?? 1;
  for(let i=0;i<p.length;i+=4){
    const r=Math.max(0,Math.min(255,p[i]*c+offset)),g=Math.max(0,Math.min(255,p[i+1]*c+offset)),b=Math.max(0,Math.min(255,p[i+2]*c+offset));
    const gray=.2126*r+.7152*g+.0722*b;
    p[i]=gray+(r-gray)*s;p[i+1]=gray+(g-gray)*s;p[i+2]=gray+(b-gray)*s;
  }
  ctx.putImageData(data,0,0);
}

// Decode only the current cut, its transition handle and the next cut. Native
// audio is the transport clock, so buffering holds the playhead in place.
class TimelinePlayer {
  private media=new Map<number,Media>();
  private images=new Map<string,HTMLCanvasElement>();
  private disposals:(()=>void)[]=[];
  private raf=0;
  private frame=0;
  private playing=false;
  private until=0;
  private closed=false;
  private total:number;
  private ctx:CanvasRenderingContext2D;
  private mix?:TimelineMix;
  private sound?:EpisodeSoundPlayer;
  private lastMeter=0;
  private stalledSince?:number;
  private request=0;
  private preparing=false;
  constructor(private seq:Sequence,canvas:HTMLCanvasElement,private callbacks:Callbacks,private audio:()=>AudioContext,private meter:(levels:number[])=>void,private proxyNotice:(message:string)=>void) {
    const [w,h]=formats[seq.ratio];
    canvas.width=w/2;canvas.height=h/2;
    this.ctx=canvas.getContext('2d')!;
    this.total=seq.clips.reduce((n,c)=>n+clipFrames(c,seq.fps),0);
    for(const l of seq.layers)if(!l.hidden && l.kind==='image' && !this.images.has(l.path)){
      const image=new Image(),still=document.createElement('canvas');this.images.set(l.path,still);
      still.width=0;
      image.onload=()=>{still.width=image.naturalWidth;still.height=image.naturalHeight;still.getContext('2d')!.drawImage(image,0,0);this.schedule();};
      image.onerror=()=>callbacks.onError('Could not load overlay '+clipName(l.path)+'.');
      image.src=clipUrl(l.path);this.disposals.push(()=>{image.onload=null;image.onerror=null;});
    }
  }
  private schedule=()=>{if(!this.closed && !this.raf)this.raf=requestAnimationFrame(this.tick);};
  private load(i:number) {
    let m=this.media.get(i);
    if(m)return m;
    const c=this.seq.clips[i],video=document.createElement('video'),picture=document.createElement('canvas');
    picture.width=this.ctx.canvas.width;picture.height=this.ctx.canvas.height;
    m={video,picture,painted:-1,target:c.start,review:'checking'};this.media.set(i,m);
    video.preload='auto';video.playsInline=true;video.muted=true;
    const entry=m;
    video.onloadedmetadata=()=>{
      if(!video.videoWidth){this.recover(i,entry);return;}
      this.position(entry,entry.target);
      if((entry.awaitingSource || entry.review==='proxy') && clipAtFrame(this.seq,this.frame)?.index===i){
        entry.awaitingSource=false;this.proxyNotice('');this.prepare();
      }
    };
    video.onloadeddata=video.onseeked=()=>{entry.painted=-1;this.schedule();};
    video.onended=video.oncanplay=this.schedule;
    video.onerror=()=>this.recover(i,entry);
    void reviewSource(c.path).then(url=>{
      if(this.closed || this.media.get(i)!==entry)return;
      entry.review=url?'proxy':'original';video.src=url || clipUrl(c.path);
    });
    return m;
  }
  private recover(i:number,entry:Media){
    if(this.closed || this.media.get(i)!==entry)return;
    const active=()=>clipAtFrame(this.seq,this.frame)?.index===i,clip=this.seq.clips[i];
    if(entry.review==='pending')return;
    if(entry.review!=='original'){entry.review='failed';if(active())this.fail(clip);return;}
    entry.review='pending';entry.video.pause();
    if(active()){this.sound?.pause();this.proxyNotice('Preparing browser preview for '+clipName(clip.path)+'…');}
    void browserReview(clip.path).then(url=>{
      if(this.closed || this.media.get(i)!==entry)return;
      entry.review='proxy';entry.video.src=url;
    }).catch(()=>{
      if(this.closed || this.media.get(i)!==entry)return;
      entry.review='failed';if(active())this.fail(clip);
    });
  }
  private position(m:Media,time:number) {
    m.target=time;m.painted=-1;
    if(!m.video.readyState)return;
    // Seeking an exact frame boundary can round down to the preceding microsecond in Chromium.
    // Choose a point just inside that frame so a paused review agrees with the rendered edit.
    const at=Math.max(0,Math.min(time+.0001,m.video.duration-.001));
    if(Math.abs(m.video.currentTime-at)>.00001)m.video.currentTime=at;
    this.schedule();
  }
  private release(i:number,m:Media) {
    const v=m.video;
    v.onloadedmetadata=v.onloadeddata=v.onseeked=v.onended=v.oncanplay=v.onerror=null;
    v.pause();this.mix?.remove(v);v.removeAttribute('src');v.load();this.media.delete(i);
  }
  private fail(c:CutClip) {
    this.proxyNotice('');
    const wasPlaying=this.playing;
    this.playing=false;this.sound?.pause();this.media.forEach(m=>m.video.pause());if(wasPlaying)this.callbacks.onStop();
    this.callbacks.onError('Live playback could not open '+clipName(c.path)+'. Use Render preview for this source.');
  }
  private prepare(continuous=false) {
    const request=++this.request;this.preparing=false;
    const hit=clipAtFrame(this.seq,this.frame);
    if(!hit)return;
    const {clip,index,offset}=hit,previous=this.seq.clips[index-1],fps=this.seq.fps;
    for(const [i,m] of this.media)if(i<index-1 || i>index+1)this.release(i,m);else m.video.pause();
    const active=this.load(index);active.video.muted=clip.mute;
    const sample=!this.playing && clip.twos?offset-offset%2:offset;
    this.position(active,clip.start+sample/fps);
    if(previous && clip.transition && clip.transition.kind!=='fade'){
      const out=this.load(index-1);out.video.muted=true;
      const tailFrame=clipFrames(previous,fps)+offset;
      this.position(out,previous.start+(!this.playing && previous.twos?tailFrame-tailFrame%2:tailFrame)/fps);
    }
    if(index+1<this.seq.clips.length){const next=this.load(index+1);next.video.muted=true;this.position(next,this.seq.clips[index+1].start);}
    if(active.review==='checking' || active.review==='pending'){active.awaitingSource=true;this.sound?.pause();this.proxyNotice('Preparing browser preview for '+clipName(clip.path)+'…');return;}
    this.proxyNotice('');
    if(active.video.error){this.recover(index,active);return;}
    if(this.playing){
      const ctx=this.audio();
      this.mix ??=new TimelineMix(ctx,this.seq.channelMode==='mono');
      this.mix.connect(active.video,mixGains(this.seq,this.seq.buses,'production',clip));
      this.sound ??=new EpisodeSoundPlayer(this.seq,ctx,this.mix,this.callbacks.onError);
      const playPicture=()=>{
        if(this.closed || !this.playing || request!==this.request)return;
        this.preparing=false;
        const at=this.frame/fps;
        void active.video.play().then(()=>{
          if(!continuous && !this.closed && this.playing && request===this.request)this.sound?.update(at,true);
        }).catch(e=>{if(!this.closed && this.playing && request===this.request && e.name!=='AbortError'){
          if(e.name==='NotSupportedError')this.recover(index,active);else this.fail(clip);
        }});
        if(previous && clip.transition && clip.transition.kind!=='fade'){
          const v=this.media.get(index-1)!.video;if(!v.ended)void v.play().catch(()=>{});
        }
      };
      if(continuous && ctx.state==='running')playPicture();
      else{
        this.preparing=true;
        void Promise.all([ctx.state==='suspended'?ctx.resume():Promise.resolve(),this.sound.prime(this.frame/fps)])
          .then(playPicture).catch(()=>{if(!this.closed && request===this.request){this.move({frame:this.frame,playing:false});this.callbacks.onStop();this.callbacks.onError('Audio could not start. Press Play timeline again.');}});
      }
    }
    this.schedule();
  }
  move(transport:Transport) {
    this.stalledSince=undefined;
    this.frame=Math.max(0,Math.min(this.total-1,transport.frame));this.playing=transport.playing;
    this.until=Math.min(this.total,transport.until ?? this.total);
    if(!this.playing){this.sound?.pause();this.meter([-Infinity,-Infinity]);}
    this.callbacks.onFrame(this.frame);this.prepare();
  }
  private tick=()=>{
    this.raf=0;
    const hit=clipAtFrame(this.seq,this.frame);
    if(!hit || this.closed)return;
    const {clip,index,offset}=hit,first=this.frame-offset,fps=this.seq.fps,m=this.media.get(index)!;
    const v=m.video,count=clipFrames(clip,fps);
    if(this.playing && !this.preparing && v.readyState>=2 && !v.seeking){
      const clock=v.ended?count:Math.max(0,Math.floor((v.currentTime-clip.start)*fps+.0001));
      const next=Math.min(first+count,first+clock);
      if(next>=this.until){
        this.move({frame:Math.max(0,Math.min(this.until-1,this.total-1)),playing:false});this.callbacks.onStop();return;
      }
      if(next!==this.frame){
        this.frame=next;this.callbacks.onFrame(next);
        if(next>=first+count){this.prepare(true);return;}
      }
    }
    if(this.playing && !this.preparing){
      if(!v.paused && !v.seeking && v.readyState>=3){
        this.stalledSince=undefined;
        this.sound?.update(first/fps+Math.max(0,v.currentTime-clip.start),true);
      }else{
        // A preloaded picture can take a display tick to start. Keep continuous voices and music
        // on the audio clock through that handoff, then pause them if the picture really stalls.
        this.stalledSince ??=performance.now();
        if(performance.now()-this.stalledSince>=70)this.sound?.pause();
      }
    }
    if(v.readyState>=2 && !v.seeking)this.draw(index,this.frame-first);
    if(this.playing && this.mix && performance.now()-this.lastMeter>=100){this.meter(this.mix.peaks());this.lastMeter=performance.now();}
    if(this.playing)this.schedule();
  };
  private picture(i:number,offset:number) {
    const m=this.media.get(i),c=this.seq.clips[i];
    if(!m || !m.video.videoWidth || m.video.seeking)return;
    const key=c.twos?offset-offset%2:offset;
    if(m.painted===key)return m.picture;
    const ctx=m.picture.getContext('2d',{willReadFrequently:true})!,{width:w,height:h}=m.picture;
    const v=m.video,scale=(this.seq.fit==='fill'?Math.max:Math.min)(w/v.videoWidth,h/v.videoHeight);
    ctx.fillStyle='black';ctx.fillRect(0,0,w,h);
    ctx.filter=c.effect==='impact' && key<(c.impactFrames ?? 2)?'invert(1)':c.effect==='cel'?'saturate(1.3) contrast(1.08)':'none';
    const dw=v.videoWidth*scale,dh=v.videoHeight*scale;
    ctx.drawImage(v,(w-dw)/2,(h-dh)/2,dw,dh);ctx.filter='none';
    if(c.effect==='cel' || c.effect==='ink'){
      const image=ctx.getImageData(0,0,w,h),p=image.data;
      for(let j=0;j<p.length;j+=4){
        if(c.effect==='cel'){for(let k=0;k<3;k++)p[j+k]=p[j+k]&224;}
        else {
          const right=j%(4*w)<4*(w-1)?j+4:j,below=j+4*w<p.length?j+4*w:j;
          const edge=Math.abs(p[j]-p[right])+Math.abs(p[j+1]-p[below+1]);
          p[j]=p[j+1]=p[j+2]=255-Math.min(255,edge*4);
        }
      }
      ctx.putImageData(image,0,0);
    }
    grade(ctx,c);m.painted=key;return m.picture;
  }
  private draw(index:number,offset:number) {
    const ctx=this.ctx,{width:w,height:h}=ctx.canvas,c=this.seq.clips[index],picture=this.picture(index,offset);
    if(!picture)return;
    ctx.fillStyle='black';ctx.fillRect(0,0,w,h);
    const transition=c.transition,frames=transition?Math.min(clipFrames(c,this.seq.fps),Math.max(1,Math.round(transition.seconds*this.seq.fps))):0;
    ctx.save();
    if(transition && offset<frames && (index || transition.kind==='fade')){
      const progress=offset/frames;
      if(transition.kind!=='fade'){
        const prev=this.seq.clips[index-1],out=this.picture(index-1,clipFrames(prev,this.seq.fps)+offset);
        if(out)ctx.drawImage(out,0,0);
      }
      if(transition.kind==='wipe'){ctx.beginPath();ctx.rect(0,0,w*progress,h);ctx.clip();}
      else ctx.globalAlpha=progress;
    }
    ctx.drawImage(picture,0,0);ctx.restore();
    for(const layer of this.seq.layers){
      if(layer.hidden)continue;
      const range=layerFrames(layer,this.seq.fps);
      if(this.frame<range.start || this.frame>=range.end)continue;
      const anchor=layerAnchor(layer),left=anchor.endsWith('left'),right=anchor.endsWith('right'),top=anchor.startsWith('top'),bottom=anchor.startsWith('bottom');
      ctx.save();
      const layerSec=(this.frame-range.start)/this.seq.fps,layerDur=Math.max(1/this.seq.fps,(range.end-range.start)/this.seq.fps);
      const fadeInAlpha=layer.fadeIn && layer.fadeIn>0?Math.min(1,Math.max(0,layerSec/layer.fadeIn)):1;
      const fadeOutAlpha=layer.fadeOut && layer.fadeOut>0?Math.min(1,Math.max(0,(layerDur-layerSec)/layer.fadeOut)):1;
      const fadeAlpha=Math.min(fadeInAlpha,fadeOutAlpha);
      if(layer.kind==='image'){
        const img=this.images.get(layer.path);
        if(img?.width){
          const scale=(layer.scale ?? .25)*Math.min(w/img.width,h/img.height),iw=img.width*scale,ih=img.height*scale;
          ctx.globalAlpha=(layer.opacity ?? 1)*fadeAlpha;
          if(layer.blend==='screen')ctx.globalCompositeOperation='screen';
          else if(layer.blend==='add')ctx.globalCompositeOperation='lighter';
          else if(layer.blend==='multiply')ctx.globalCompositeOperation='multiply';
          ctx.drawImage(img,left?Math.min(w-iw,w*.04):right?Math.max(0,w-iw-w*.04):(w-iw)/2,
            top?Math.min(h-ih,h*.04):bottom?Math.max(0,h-ih-h*.04):(h-ih)/2,iw,ih);
        }
      }else if(layer.kind==='video'){
        // Video overlays composite at full fidelity in FFmpeg export & preview renders
      }else{
        ctx.globalAlpha=fadeAlpha;
        const font=h*(layer.size ?? (layer.kind==='title'?.095:.054))*.86;
        ctx.font=(layer.kind==='title'?'bold ':'')+font+'px Arial, sans-serif';
        const lines:string[]=[];
        for(const paragraph of layer.text.split(/\r?\n/)){
          let line='';
          for(const word of paragraph.split(/\s+/)){
            const candidate=line?line+' '+word:word;
            if(line && ctx.measureText(candidate).width>w*.89){lines.push(line);line=word;}else line=candidate;
          }
          lines.push(line);
        }
        const lineHeight=font*1.15,block=lines.length*lineHeight;
        const y=top?h*.06:bottom?h*.94-block:(h-block)/2,x=left?w*.055:right?w*.945:w/2;
        ctx.textAlign=left?'left':right?'right':'center';ctx.textBaseline='middle';ctx.lineJoin='round';
        ctx.strokeStyle='#101010';ctx.lineWidth=Math.max(2,h*.005);ctx.fillStyle=layer.color ?? 'white';
        lines.forEach((line,i)=>{const cy=y+(i+.5)*lineHeight;ctx.strokeText(line,x,cy,w*.89);ctx.fillText(line,x,cy,w*.89);});
      }
      ctx.restore();
    }
    grade(ctx,this.seq);
  }
  close(){this.closed=true;cancelAnimationFrame(this.raf);this.sound?.close();this.media.forEach((m,i)=>this.release(i,m));this.mix?.close();this.disposals.forEach(fn=>fn());}
}

export function TimelineMonitor({seq,transport,onFrame,onStop,onError}:{seq:Sequence;transport:Transport}&Callbacks) {
  const canvas=useRef<HTMLCanvasElement>(null),engine=useRef<TimelinePlayer>(),current=useRef(transport.frame);
  const callbacks=useRef({onFrame,onStop,onError});callbacks.current={onFrame,onStop,onError};
  const command=useRef(transport);command.current=transport;
  const audio=useRef<AudioContext>();
  const [peaks,setPeaks]=useState([-Infinity,-Infinity]);
  const [proxyNotice,setProxyNotice]=useState('');
  useLayoutEffect(()=>()=>{if(audio.current)void audio.current.close();audio.current=undefined;},[]);
  useLayoutEffect(()=>{
    const player=new TimelinePlayer(seq,canvas.current!,{
      onFrame:f=>{current.current=f;callbacks.current.onFrame(f);},onStop:()=>callbacks.current.onStop(),onError:s=>callbacks.current.onError(s),
    },()=>audio.current ??=new AudioContext(),setPeaks,setProxyNotice);
    engine.current=player;player.move({...command.current,frame:current.current});
    return ()=>{player.close();engine.current=undefined;};
  },[seq]);
  useLayoutEffect(()=>engine.current?.move(transport),[transport]);
  return <><div className="cut-screen"><canvas ref={canvas} aria-label="Live edited sequence" className="cut-live-canvas"/>{proxyNotice && <span role="status" className="cut-proxy-status">{proxyNotice}</span>}</div>
    <div className="cut-mix-meter" aria-label="Output peak levels">{peaks.map((db,i)=><label key={i}>{i?'R':'L'}
      <meter aria-label={i?'Right peak':'Left peak'} min={-60} max={0} value={Math.max(-60,Math.min(0,db))}/>
      <span>{Number.isFinite(db)?db.toFixed(1):'−∞'} dBFS</span></label>)}</div></>;
}
