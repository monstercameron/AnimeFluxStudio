import type { TimelineEvent } from './storyTimeline';

type Episode = { id:string; plotlineIds?:string[]; characterIds?:string[] };
export function episodeConnections(episode: Episode, timeline: TimelineEvent[], people: ReadonlySet<string>) {
  const events = timeline.filter(event => event.plots.includes(episode.id));
  const characters = new Set(episode.characterIds);
  for (const event of events) {
    for (const id of event.subjects) if (people.has(id)) characters.add(id);
  }
  return {events, characters};
}

export function episodePlotlines(episode: Episode, timeline: TimelineEvent[], plotIds: ReadonlySet<string>) {
  const ids = new Set(episode.plotlineIds);
  for (const event of timeline) {
    if (event.plots.includes(episode.id))
      for (const id of event.plots) if (plotIds.has(id)) ids.add(id);
  }
  return ids;
}

export function touchesBackstory(event: TimelineEvent, id:string) {
  return event.subjects.includes(id) || !!event.backstories?.includes(id);
}
