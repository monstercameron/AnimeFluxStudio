import { useState, type Dispatch, type SetStateAction } from 'react';
import { Box, MapPin, Plus, Trash2 } from 'lucide-react';
import { ENVIRONMENT_PRESETS, STAGE_PROP_KINDS, cloneStageProps, getEnvironmentPreset, getStagePropKindDef, resolveEnvironment } from '../core/environments';
import { PROP_LIBRARY } from '../core/props';
import type { EnvironmentSettings, PropId, ShotState, StageProp, StagePropKind, Vec3 } from '../core/types';
import { Workspace } from './Workspace';

type SceneProps = { shot: ShotState; setShot: Dispatch<SetStateAction<ShotState>> };

export function Locations({ shot, setShot }: SceneProps) {
  const { environment } = resolveEnvironment(shot);
  const [choice, setChoice] = useState(environment.presetId);
  const [replaceProps, setReplaceProps] = useState(false);
  const preset = getEnvironmentPreset(choice) ?? ENVIRONMENT_PRESETS[0];
  function edit(settings: Partial<EnvironmentSettings>) {
    setShot(s => ({ ...s, ...resolveEnvironment(s), environment: { ...resolveEnvironment(s).environment, ...settings } }));
  }
  return <Workspace title="locations">
    <div className="story-layout">
      <nav className="story-index" aria-label="Location library"><h2>Location library</h2>
        {ENVIRONMENT_PRESETS.map(item => <button key={item.id} className="story-item" aria-current={preset.id === item.id ? 'true' : undefined}
          onClick={() => setChoice(item.id)}><MapPin size={15}/><span>{item.name}</span></button>)}
      </nav>
      <div className="department-panels">
        <section className="department-panel location-preset">
          <div className="location-colors" aria-label="Location palette">
            {[preset.settings.skyColor, preset.settings.groundColor, preset.settings.keyLightColor, preset.settings.rimLightColor].map((color, i) =>
              <span key={i} style={{ backgroundColor: color }} />)}
          </div>
          <h2>{preset.name}</h2><p>{preset.description}</p>
          <label className="check-field"><input type="checkbox" checked={replaceProps} onChange={e => setReplaceProps(e.target.checked)} /> Replace set dressing with preset props</label>
          <button className="btn primary" onClick={() => setShot(s => ({ ...s, environmentName: preset.environmentName,
            environment: { ...preset.settings }, stageProps: replaceProps ? cloneStageProps(preset.stageProps) : resolveEnvironment(s).stageProps }))}>Apply to shot</button>
        </section>
        <section className="department-panel"><h2>Shooting location</h2>
          <label className="form-field">Location name<input type="text" value={shot.environmentName} onChange={e => setShot(s => ({ ...s, environmentName: e.target.value }))}/></label>
          <div className="form-pair">
            <label className="form-field">Time of day<select value={environment.timeOfDay} onChange={e => edit({ timeOfDay: e.target.value as EnvironmentSettings['timeOfDay'] })}>
              {['dawn','day','sunset','night'].map(v => <option key={v}>{v}</option>)}</select></label>
            <label className="form-field">Weather<select value={environment.weather} onChange={e => edit({ weather: e.target.value as EnvironmentSettings['weather'] })}>
              {['clear','rain','snow','petals','embers','fog'].map(v => <option key={v}>{v}</option>)}</select></label>
          </div>
        </section>
      </div>
    </div>
  </Workspace>;
}

export function PropsDepartment({ shot, setShot }: SceneProps) {
  const { stageProps } = resolveEnvironment(shot);
  const [selected, select] = useState<string | null>(null);
  const [kind, setKind] = useState<StagePropKind>('crate');
  const [actorId, setActorId] = useState(shot.actors[0]?.character.id);
  const actor = shot.actors.find(a => a.character.id === actorId) ?? shot.actors[0];
  const prop = stageProps.find(p => p.id === selected);
  function updateProps(change: (items: StageProp[]) => StageProp[]) {
    setShot(s => { const scene = resolveEnvironment(s); return { ...s, ...scene, stageProps: change(scene.stageProps) }; });
  }
  function edit(patch: Partial<StageProp>) {
    updateProps(items => items.map(item => item.id === selected ? { ...item, ...patch } : item));
  }
  function add() {
    const def = getStagePropKindDef(kind);
    const item: StageProp = { id: crypto.randomUUID(), label: def.name, kind, color: def.defaultColor,
      position: [0, 0, 0], rotationYDeg: 0, scale: [1, 1, 1] };
    updateProps(items => [...items, item]);
    select(item.id);
  }
  return <Workspace title="props">
    <div className="story-layout">
      <nav className="story-index" aria-label="Prop inventory">
        <button className="story-item" aria-current={!prop ? 'true' : undefined} onClick={() => select(null)}>Hand props</button>
        <div className="story-index-heading"><h2>Set dressing</h2><span>{stageProps.length}</span></div>
        {stageProps.map(item => <button key={item.id} className="story-item" aria-current={prop?.id === item.id ? 'true' : undefined}
          onClick={() => select(item.id)}><Box size={14} /><span>{item.label}</span></button>)}
      </nav>
      <div className="department-panels">
        <section className="department-panel"><h2>Add set dressing</h2>
          <div className="inline-fields"><select aria-label="Set piece type" value={kind} onChange={e => setKind(e.target.value as StagePropKind)}>
            {STAGE_PROP_KINDS.map(item => <option key={item.kind} value={item.kind}>{item.name}</option>)}</select>
            <button className="btn primary" onClick={add}><Plus size={14}/> Add to set</button></div>
        </section>
        {prop ? <section className="department-panel">
          <div className="panel-heading"><h2>{getStagePropKindDef(prop.kind).name}</h2>
            <button className="btn danger" onClick={() => {
              if (window.confirm(`Remove “${prop.label}” from this set?`)) { updateProps(items => items.filter(p => p.id !== prop.id)); select(null); }
            }}><Trash2 size={13}/> Remove</button></div>
          <label className="form-field">Prop label<input type="text" value={prop.label} onChange={e => edit({ label: e.target.value })}/></label>
          <fieldset className="axis-fields"><legend>Position in metres</legend>{['X', 'Y', 'Z'].map((axis, i) =>
            <label className="form-field" key={axis}>{axis}<input type="number" step="0.1" key={prop.id + ':' + prop.position[i]}
              defaultValue={prop.position[i]} onBlur={e => {
                if (!Number.isFinite(e.target.valueAsNumber)) { e.target.value = String(prop.position[i]); return; }
                const position: Vec3 = [...prop.position]; position[i] = e.target.valueAsNumber;
                if (position[i] !== prop.position[i]) edit({ position });
              }}/></label>)}</fieldset>
        </section> : actor && <section className="department-panel"><h2>Hand props</h2>
          <label className="form-field">Cast member<select value={actor.character.id} onChange={e => setActorId(e.target.value)}>
            {shot.actors.map(a => <option key={a.character.id} value={a.character.id}>{a.character.name}</option>)}</select></label>
          <div className="form-pair">{(['rightHandProp','leftHandProp'] as const).map(hand =>
            <label key={hand} className="form-field">{hand === 'rightHandProp' ? 'Right hand' : 'Left hand'}
              <select value={actor.character[hand] ?? (hand === 'rightHandProp' && actor.character.showKatana ? 'katana' : 'none')} onChange={e => {
                const value = e.target.value as PropId;
                setShot(s => ({ ...s, actors: s.actors.map(a => a.character.id === actor.character.id
                  ? { ...a, character: { ...a.character, [hand]: value, ...(hand === 'rightHandProp' && { showKatana: value !== 'none' }) } } : a) }));
              }}>{PROP_LIBRARY.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>)}</div>
        </section>}
      </div>
    </div>
  </Workspace>;
}
