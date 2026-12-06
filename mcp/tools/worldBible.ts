import { bibleTemplates } from '../../src/core/worldBible';
import { checkContinuity, timelineEventSchema } from '../../src/core/storyTimeline';
import { episodeSchema, subplotSchema, loadStory, saveStory, timelineSubjects } from '../../server/story';
import { storyGraph } from '../../src/core/storyGraph';
import { z } from 'zod';
import {
  bibleCreateSchema, bibleFilterSchema, bibleIdSchema, bibleUpdateSchema, bibleVersionSchema,
  createBibleEntry, deleteBibleEntry, getBibleEntry, listBibleEntries, updateBibleEntry,
} from '../../server/worldBible';
import { jsonResult, type McpToolModule } from '../registry';

export const worldBibleModule: McpToolModule = {
  name: 'world-bible',
  register(server, { db }) {
    server.registerTool('get_story_graph', {
      description:'Read the main plot, timeline, episodes, plotlines, event participation, backstories, cast, lore references and mysteries with episode clues and their reveals. Edges have a label in each direction.', inputSchema:{},
    }, async () => {
      const s=loadStory(db.raw);
      const {nodes,edges}=storyGraph(s,listBibleEntries(db.raw),db.listRosterCharacters());
      return jsonResult({revision:s.revision,nodes:[...nodes].map(([key,node])=>({key,...node})),edges,episodes:s.episodes,subplots:s.subplots});
    });
    server.registerTool('save_story_subplot', {
      description:'Create or update a subplot. Use the story graph revision and a subplot UUID. parentPlotIds accepts plotline IDs or main for the series main plot. Pass an empty list to leave the subplot unattached.',
      inputSchema:{revision:z.number().int().nonnegative(),subplot:subplotSchema},
    }, async ({revision,subplot})=>{
      const story=loadStory(db.raw);
      const subplots=story.subplots.some(s=>s.id===subplot.id)?story.subplots.map(s=>s.id===subplot.id?subplot:s):[...story.subplots,subplot];
      const next=saveStory(db.raw,{...story,revision,subplots});
      if(next===null) throw new Error('The story changed. Reload the graph before saving.');
      return jsonResult({revision:next,subplot});
    });
    server.registerTool('save_story_episode', {
      description:'Create or edit an episode, its direct plotlines and assigned characters. Optional eventIds selects the world events depicted. Use the revision from get_story_graph.',
      inputSchema:{revision:z.number().int().nonnegative(),episode:episodeSchema,eventIds:z.array(z.string().uuid()).optional()},
    }, async ({revision,episode,eventIds})=>{
      const s=loadStory(db.raw);
      if (eventIds?.some(id=>!s.timeline.some(e=>e.id===id))) throw new Error('Unknown world timeline event.');
      const episodes=s.episodes.some(e=>e.id===episode.id)?s.episodes.map(e=>e.id===episode.id?episode:e):[...s.episodes,episode];
      const timeline=s.timeline.map(e=>{
        if (!eventIds || e.plots.includes(episode.id)===eventIds.includes(e.id)) return e;
        return {...e,plots:eventIds.includes(e.id)?[...e.plots,episode.id]:e.plots.filter(id=>id!==episode.id)};
      });
      const next=saveStory(db.raw,{...s,revision,episodes,timeline});
      if(next===null) throw new Error('The story changed. Reload the graph before saving.');
      return jsonResult({revision:next,id:episode.id});
    });
    server.registerTool('get_world_timeline', {
      description: 'Read the shared chronology, revision, plots, episodes, person/item IDs and continuity issues.', inputSchema: {},
    }, async () => {
      const s = loadStory(db.raw);
      const plots = [...s.plotlines, ...s.subplots, ...s.episodes].map(({id,title}) => ({id,title}));
      const subjects = timelineSubjects(db.raw);
      return jsonResult({ revision:s.revision, timeline:s.timeline, plots, subjects, issues:checkContinuity(s.timeline,plots,subjects) });
    });
    server.registerTool('save_world_timeline_event', {
      description: 'Create or update one shared timeline event. Use a UUID and the revision from get_world_timeline. Canon events require a world beat and consistent references.',
      inputSchema:{revision:z.number().int().nonnegative(),event:timelineEventSchema},
    }, async ({revision,event}) => {
      const story = loadStory(db.raw);
      const timeline = [...story.timeline.filter(e => e.id !== event.id), event];
      const next = saveStory(db.raw, {...story, revision, timeline});
      if (next === null) throw new Error('The story changed. Reload the world timeline before saving.');
      return jsonResult({revision:next,event});
    });
    server.registerTool('list_world_templates', {
      description: 'List the standard world-building artifacts, template IDs, field keys, and writing prompts.',
      inputSchema: {},
    }, async () => jsonResult(bibleTemplates));
    server.registerTool('list_world_entries', {
      description: 'Search the project world bible by text, template, or canon status. Returns entry IDs and revisions.',
      inputSchema: bibleFilterSchema.shape,
    }, async input => jsonResult(listBibleEntries(db.raw, input).map(({ id, title, status, templateId, revision }) =>
      ({ id, title, status, templateId, revision }))));
    server.registerTool('get_world_entry', {
      description: 'Read a complete lore entry with its fields, source, references, and current revision.',
      inputSchema: bibleIdSchema.shape,
    }, async ({ id }) => jsonResult(getBibleEntry(db.raw, id)));
    server.registerTool('create_world_entry', {
      description: 'Create another instance of a world-building template. Use list_world_templates to discover field keys.',
      inputSchema: bibleCreateSchema.shape,
    }, async input => jsonResult(createBibleEntry(db.raw, input)));
    server.registerTool('update_world_entry', {
      description: 'Fill or revise a lore entry. Supply the last-read revision and only the fields to change. Returns the new revision.',
      inputSchema: bibleUpdateSchema.shape,
    }, async input => jsonResult(updateBibleEntry(db.raw, input)));
    server.registerTool('delete_world_entry', {
      description: 'Delete an entry at its last-read revision. Remove links pointing to it first.',
      inputSchema: bibleVersionSchema.shape,
    }, async input => jsonResult(deleteBibleEntry(db.raw, input)));
    server.registerResource('world-bible', 'anime-bones://world-bible', {
      title: 'World bible', mimeType: 'application/json', description: 'Complete project lore and linked world-building records.',
    }, async uri => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(listBibleEntries(db.raw)) }] }));
  },
};
