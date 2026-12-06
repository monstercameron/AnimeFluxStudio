import {useRef,useState} from 'react';
import {clipUrl} from '../core/sequence';
import type {AudioCue} from '../core/sequenceAudio';
import {trpc} from '../core/sqliteClient';

type Variation=Awaited<ReturnType<typeof trpc.createSoundVariation.mutate>>;
export function SoundVariation({cue,place,refresh}:{cue:AudioCue;place:(v:Variation)=>void;refresh:()=>Promise<void>}){
  const [pitch,setPitch]=useState('0'),[speed,setSpeed]=useState('1'),[formants,setFormants]=useState(cue.role==='dialogue');
  const [high,setHigh]=useState(''),[low,setLow]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [result,setResult]=useState<{key:string;asset:Variation}>();
  const key=JSON.stringify([cue.path,cue.sourceIn,cue.sourceOut,pitch,speed,formants,high,low]);
  const latest=useRef(key);latest.current=key;
  const valid=!!pitch.trim() && +pitch>=-12 && +pitch<=12 && +speed>=.5 && +speed<=2 &&
    (!high || +high>=20 && +high<=20000) && (!low || +low>=20 && +low<=20000) && (!high || !low || +high<+low);
  async function generate(){
    setBusy(true);setError('');
    try{
      const asset=await trpc.createSoundVariation.mutate({path:cue.path,sourceIn:cue.sourceIn,sourceOut:cue.sourceOut,
        semitones:+pitch,speed:+speed,preserveFormants:formants,highpassHz:high?+high:undefined,lowpassHz:low?+low:undefined});
      if(latest.current===key)setResult({key,asset});
      await refresh();
    }catch(e){if(latest.current===key)setError(e instanceof Error?e.message:String(e));}
    finally{setBusy(false);}
  }
  return <details><summary>Sound design</summary><div className="cut-cue-fields">
    <label>Pitch (semitones)<input type="number" min="-12" max="12" step=".25" value={pitch} onChange={e=>setPitch(e.target.value)}/></label>
    <label>Playback speed<input type="number" min=".5" max="2" step=".05" value={speed} onChange={e=>setSpeed(e.target.value)}/></label>
    <label>High-pass (Hz)<input type="number" min="20" max="20000" placeholder="Off" value={high} onChange={e=>setHigh(e.target.value)}/></label>
    <label>Low-pass (Hz)<input type="number" min="20" max="20000" placeholder="Off" value={low} onChange={e=>setLow(e.target.value)}/></label>
    <label><input type="checkbox" checked={formants} disabled={!+pitch} onChange={e=>setFormants(e.target.checked)}/> Preserve vocal formants</label>
    <button className="btn" disabled={!valid || busy} onClick={()=>void generate()}>{busy?'Preparing variation…':'Create variation'}</button>
    {error && <p role="alert">{error}</p>}
    {result?.key===key && <div className="cut-take"><span><strong>{cue.label}</strong><small>{result.asset.duration.toFixed(2)} s · {result.asset.channels===1?'mono':'stereo'}</small></span>
      <audio controls preload="none" aria-label="Audition sound variation" src={clipUrl(result.asset.path)}/>
      <button className="btn" onClick={()=>place(result.asset)}>Place variation at playhead</button></div>}
  </div></details>;
}
