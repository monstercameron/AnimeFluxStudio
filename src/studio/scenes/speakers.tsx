import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Portrait } from '../Portrait';
import { CastMember, CastPortrait, loadCast } from '../voice/shared';
import { createClientLogger } from '../../core/clientLog';

const log = createClientLogger('scenes');

/** The cast, for putting a face to each speaker. Looked at again when the window comes back. */
export function useCast() {
  const [cast, setCast] = useState<CastMember[]>([]);
  const [ready, setReady] = useState(false);
  const load = useCallback(() => {
    loadCast()
      .then(setCast)
      .catch((err) => log.warn('cast.failed', undefined, err))
      .finally(() => setReady(true));
  }, []);
  useEffect(() => {
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load]);
  const byId = useMemo(() => new Map(cast.map((m) => [m.id, m])), [cast]);
  return { cast, byId, ready };
}

/** A speaker's face: the shared portrait, whether or not the cast list knows them. */
export const SpeakerFace: React.FC<{ id: string; member?: CastMember | null; size: number }> = ({ id, member, size }) =>
  member ? <CastPortrait member={member} size={size} /> : <Portrait id={id} size={size} name={id} />;

/** Faces side by side, overlapping a little, for the board's rows. */
export const SpeakerStack: React.FC<{ ids: string[]; byId: Map<string, CastMember>; max?: number }> = ({ ids, byId, max = 4 }) => {
  if (ids.length === 0) return <span className="speaker-stack speaker-stack-empty">No dialogue yet</span>;
  const shown = ids.slice(0, max);
  const names = ids.map((id) => byId.get(id)?.name ?? id).join(', ');
  return (
    <span className="speaker-stack" data-tip={names} role="img" aria-label={`Speakers: ${names}`}>
      {shown.map((id) => (
        <SpeakerFace key={id} id={id} member={byId.get(id)} size={26} />
      ))}
      {ids.length > max && <span className="speaker-more">+{ids.length - max}</span>}
    </span>
  );
};
