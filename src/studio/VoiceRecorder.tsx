import {useEffect,useRef,useState,type MutableRefObject} from 'react';
import {prepareVoiceTake,recordVoice} from '../core/voiceCapture';

type Phase='idle'|'requesting'|'recording'|'preparing'|'saving';
export function VoiceRecorder({open,owner,save}:{open:boolean;owner:MutableRefObject<AbortController|null>;save:(file:File)=>Promise<boolean>}){
  const session=useRef<AbortController|null>(null),stop=useRef<()=>void>(()=>{}),alive=useRef(true);
  const [phase,setPhase]=useState<Phase>('idle'),[draft,setDraft]=useState<{wav:Blob;duration:number;url:string}>();
  const [name,setName]=useState(''),[error,setError]=useState(''),[level,setLevel]=useState(-60),[elapsed,setElapsed]=useState(0);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;session.current?.abort();if(owner.current===session.current)owner.current=null;};},[owner]);
  useEffect(()=>{if(!open)session.current?.abort();},[open]);
  useEffect(()=>()=>{if(draft)URL.revokeObjectURL(draft.url);},[draft]);
  async function record(){
    if(owner.current || session.current){setError('Finish the active recording first.');return;}
    const controller=new AbortController();owner.current=controller;session.current=controller;
    setPhase('requesting');setError('');setElapsed(0);setLevel(-60);
    let timer:ReturnType<typeof setInterval>|undefined;
    try{
      const input=await recordVoice(controller.signal);
      stop.current=input.stop;setPhase('recording');const start=performance.now();
      timer=setInterval(()=>{setLevel(input.peak());setElapsed((performance.now()-start)/1000);},120);
      const audio=await input.complete;
      if(controller.signal.aborted || !alive.current)return;
      setPhase('preparing');const take=await prepareVoiceTake(audio);
      if(controller.signal.aborted || !alive.current)return;
      setDraft({...take,url:URL.createObjectURL(take.wav)});
      setName('Pickup '+new Date().toISOString().slice(0,19).replace(/[T:]/g,'-'));
    }catch(e){if(alive.current && !controller.signal.aborted)setError(e instanceof Error?e.message:'Could not capture voice.');}
    finally{clearInterval(timer);if(owner.current===controller)owner.current=null;session.current=null;if(alive.current)setPhase('idle');}
  }
  async function keep(){
    if(!draft || phase!=='idle')return;
    setPhase('saving');
    try{if(await save(new File([draft.wav],name.trim()+'.wav',{type:'audio/wav'})) && alive.current)setDraft(undefined);}
    finally{if(alive.current)setPhase('idle');}
  }
  return <div className="cut-record"><div className="cut-actions">
    {!draft && phase==='idle' && <button className="btn" onClick={()=>void record()}>Record microphone take</button>}
    {phase==='requesting' && <button className="btn" onClick={()=>session.current?.abort()}>Cancel microphone request</button>}
    {phase==='recording' && <><button className="btn" onClick={()=>stop.current()}>Stop recording</button>
      <meter aria-label="Microphone peak level" min="-60" max="0" value={level}/><output>{elapsed.toFixed(1)} s · {Math.round(level)} dBFS</output></>}
    {phase==='preparing' && <span role="status">Preparing take…</span>}
    {error && <span role="alert">{error}</span>}</div>
    {draft && <div className="cut-take"><label>Take name<input maxLength={100} value={name} onChange={e=>setName(e.target.value)}/></label>
      <audio controls aria-label="Audition microphone take" src={draft.url}/><small>{draft.duration.toFixed(2)} s · 48 kHz mono</small>
      <button className="btn" disabled={!name.trim() || phase!=='idle'} onClick={()=>void keep()}>Save recorded take</button>
      <button className="btn" disabled={phase!=='idle'} onClick={()=>setDraft(undefined)}>Discard take</button></div>}
  </div>;
}
