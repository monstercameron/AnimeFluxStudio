import { z } from 'zod';

const links = z.array(z.string().min(1)).refine(ids => new Set(ids).size === ids.length);
const beat = z.number().int().safe().nullable();
export const timelineEventSchema = z.object({
  id: z.string().uuid(), title: z.string().trim().min(1), note: z.string(),
  status: z.enum(['Draft', 'Canon']), year: z.number().int().safe().nullable(),
  start: beat, end: beat, when: z.string(), place: z.string(),
  plots: links, subjects: links, after: links,
  major: z.boolean().optional(), backstories: links.optional(),
});
export const timelineSchema = z.array(timelineEventSchema)
  .refine(events => new Set(events.map(event => event.id)).size === events.length);
export type TimelineEvent = z.infer<typeof timelineEventSchema>;
type Named = { id: string; title: string };
export type ContinuityIssue = { events: string[]; message: string };

export function checkContinuity(events: TimelineEvent[], plots: Named[], subjects: (Named & {availableFrom?:string})[]): ContinuityIssue[] {
  const issues: ContinuityIssue[] = [];
  const byId = new Map(events.map(e => [e.id, e]));
  const names = new Map(subjects.map(s => [s.id, s.title]));
  const origins = new Map(subjects.map(s => [s.id, s.availableFrom]));
  const plotIds = new Set(plots.map(p => p.id));
  const add = (message: string, ...ids: string[]) => issues.push({ events: ids, message });
  for (const e of events) {
    if (e.status === 'Canon' && e.start === null) add('Place this canon event on the world timeline.', e.id);
    if (e.end !== null && (e.start === null || e.end < e.start))
      add('End beat needs a start beat at or before it.', e.id);
    if (e.plots.some(id => !plotIds.has(id))) add('A linked plot or episode has been removed.', e.id);
    if (e.subjects.some(id => !names.has(id))) add('A linked person or item has been removed.', e.id);
    if (e.backstories?.some(id => !names.has(id))) add('A referenced backstory has been removed.', e.id);
    for (const id of e.subjects) {
      const originId = origins.get(id);
      if (!originId || originId === e.id) continue;
      const origin = byId.get(originId);
      if (!origin) add('The origin event for ' + names.get(id) + ' is missing.', e.id);
      else if (origin.start !== null && e.start !== null && e.start < origin.start)
        add(names.get(id) + ' appears before its origin in “' + origin.title + '”.', e.id, origin.id);
    }
    for (const id of e.after) {
      const prior = byId.get(id);
      if (!prior) add('A required earlier event has been removed.', e.id);
      else if (e.status === 'Canon' && prior.status === 'Draft') add('A required earlier event is still a draft.', e.id);
      else if (e.start !== null && prior.start !== null && e.start <= (prior.end ?? prior.start))
        add('Must happen after “' + prior.title + '” ends.', e.id, prior.id);
    }
  }
  // Following prerequisites must never lead back to an event already on the current path.
  const done = new Set<string>();
  const path = new Set<string>();
  function visit(id: string) {
    if (path.has(id)) {
      const stack = [...path];
      const loop = stack.slice(stack.indexOf(id));
      add('Circular event order: ' + [...loop, id].map(key => byId.get(key)!.title).join(' → '), ...loop);
      return;
    }
    if (done.has(id) || !byId.has(id)) return;
    path.add(id);
    for (const prior of byId.get(id)!.after) visit(prior);
    path.delete(id);
    done.add(id);
  }
  for (const e of events) visit(e.id);
  const dated = events.filter(e => e.start !== null && e.year !== null).sort((a,b) => a.start! - b.start!);
  for (const [i, early] of dated.entries()) {
    for (let j = i + 1; j < dated.length; j++) {
      const late = dated[j];
      if (early.year! > late.year! || (early.start === late.start && early.year !== late.year))
        add('The world years disagree with the order of the start beats.', early.id, late.id);
    }
  }
  const placed = events.filter(e => e.start !== null && e.place.trim()).sort((a,b) => a.start! - b.start!);
  for (const [index, left] of placed.entries()) {
    for (let j = index + 1; j < placed.length; j++) {
      const right = placed[j];
      if (right.start! > (left.end ?? left.start!)) break;
      if (left.place.trim().toLowerCase() === right.place.trim().toLowerCase()) continue;
      const shared = left.subjects.filter(id => right.subjects.includes(id) && names.has(id));
      if (shared.length) add(shared.map(id => names.get(id)).join(', ') + ' appears in both ' + left.place
        + ' and ' + right.place + ' during overlapping beats.', left.id, right.id);
    }
  }
  return issues;
}
