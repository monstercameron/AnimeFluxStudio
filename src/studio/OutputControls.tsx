import {useState} from 'react';
import type {Adjustments} from '../core/outputControls';

const controls=[
  {key:'brightness',label:'Brightness',min:-100,max:100,scale:100,neutral:0,unit:'%'},
  {key:'contrast',label:'Contrast',min:0,max:200,scale:100,neutral:1,unit:'%'},
  {key:'saturation',label:'Saturation',min:0,max:200,scale:100,neutral:1,unit:'%'},
  {key:'bloom',label:'Satsuei bloom',min:0,max:100,scale:100,neutral:0,unit:'%'},
  {key:'celSharpen',label:'Cel-ink sharpen',min:0,max:100,scale:100,neutral:0,unit:'%'},
  {key:'grain',label:'35mm grain',min:0,max:100,scale:100,neutral:0,unit:'%'},
  {key:'vignette',label:'Vignette',min:0,max:100,scale:100,neutral:0,unit:'%'},
  {key:'gainDb',label:'Gain',min:-60,max:12,scale:1,neutral:0,unit:' dB'},
  {key:'balance',label:'Stereo balance',min:-100,max:100,scale:100,neutral:0,unit:'%'},
] as const;

function AdjustmentSlider({spec,value,scope,change}:{spec:typeof controls[number];value:number;scope:string;change:(v:number)=>void}) {
  const [draft,setDraft]=useState<number|null>(null);
  const shown=draft ?? Math.round(value*spec.scale);
  const display=spec.key==='balance'?(shown===0?'Center':Math.abs(shown)+'% '+(shown<0?'L':'R')):shown+spec.unit;
  function commit(input:HTMLInputElement) {
    const n=input.valueAsNumber/spec.scale;setDraft(null);if(n!==value)change(n);
  }
  return <label className="cut-adjustment"><span>{spec.label}</span><output>{display}</output>
    <input type="range" aria-label={scope+' '+spec.label} aria-valuetext={display} min={spec.min} max={spec.max} value={shown}
      onChange={e=>setDraft(e.currentTarget.valueAsNumber)} onPointerUp={e=>commit(e.currentTarget)} onKeyUp={e=>commit(e.currentTarget)}
      onBlur={e=>{if(draft!==null)commit(e.currentTarget);}} onPointerCancel={()=>setDraft(null)}/></label>;
}

export function OutputControls({scope,values,change}:{scope:'Master'|'Clip';values:Adjustments;change:(patch:Adjustments)=>void}) {
  return <details className="cut-output-controls"><summary>{scope==='Master'?'Output picture and sound':'Clip picture and sound'}</summary>
    <div>{controls.map(spec=><AdjustmentSlider key={spec.key} spec={spec} scope={scope} value={values[spec.key] ?? spec.neutral} change={v=>change({[spec.key]:v})}/>)}
      <button className="btn" disabled={controls.every(s=>(values[s.key] ?? s.neutral)===s.neutral)}
        onClick={()=>change({brightness:0,contrast:1,saturation:1,bloom:0,celSharpen:0,grain:0,vignette:0,gainDb:0,balance:0})}>Reset {scope.toLowerCase()} adjustments</button>
    </div></details>;
}
