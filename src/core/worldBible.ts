export type BibleField = { key: string; label: string; prompt: string };
type FieldSpec = [key: string, label: string, prompt: string];
function template(id: string, group: string, name: string, fields: FieldSpec[]) {
  return { id, group, name, fields: fields.map(([key, label, prompt]) => ({ key, label, prompt })) };
}

export const bibleTemplates = [
  template('world_brief', 'Foundations', 'World brief', [
    ['premise', 'Defining premise', 'What makes a story possible here that could happen nowhere else?'],
    ['everyday', 'Ordinary life', 'Follow an ordinary resident through one day.'],
    ['tension', 'Central tensions', 'Which competing needs keep this world in motion?'],
    ['tone', 'Visual and tonal language', 'Describe recurring silhouettes, sounds, textures, and contrasts.'],
    ['boundaries', 'Creative boundaries', 'What belongs in this world? What would break its identity?'],
  ]),
  template('cosmology', 'Foundations', 'Cosmology and origins', [
    ['creation', 'Origins', 'How did the world begin? Who tells a different version?'],
    ['realms', 'Realms and boundaries', 'Which planes, skies, or afterlives exist, and who can cross between them?'],
    ['truth', 'Truth and belief', 'What is objectively true, and what do inhabitants only believe?'],
  ]),
  template('world_rule', 'Foundations', 'Rule of the world', [
    ['rule', 'Rule', 'State one rule clearly enough for two writers to apply it consistently.'],
    ['scope', 'Scope and exceptions', 'Where does it hold, and under what conditions can it fail?'],
    ['consequence', 'On-screen consequence', 'Show a scene where someone learns the rule the hard way.'],
  ]),
  template('power_system', 'Foundations', 'Power system', [
    ['source', 'Source and access', 'Where does power come from, and who can learn or inherit it?'],
    ['mechanics', 'Mechanics and progression', 'What can a novice do? What changes through mastery?'],
    ['cost', 'Costs, limits, and counters', 'What is spent, what is impossible, and how can an opponent respond?'],
    ['signature', 'Screen language', 'How does the audience recognize activation, strain, and failure?'],
  ]),
  template('atlas', 'Places and life', 'World atlas', [
    ['regions', 'Regions and borders', 'Describe the major landmasses, territories, and contested boundaries.'],
    ['routes', 'Routes and travel times', 'Record distances, normal travel times, and natural barriers.'],
    ['climate', 'Climate and resources', 'What changes by region or season? What is scarce?'],
    ['map', 'Map references', 'Identify the map file or sketch, its scale, and its orientation.'],
  ]),
  template('country', 'Places and life', 'Country dossier', [
    ['identity', 'Names and identity', 'What do residents call the country and themselves? What names appear on foreign maps?'],
    ['territory', 'Territory and capital', 'Name the capital, constituent regions, neighbors, and any disputed borders.'],
    ['people', 'Peoples and languages', 'Who lives here? Which languages are official, and which do people speak at home?'],
    ['state', 'State and institutions', 'Who governs from the capital? Which decisions belong to provinces or local communities?'],
    ['relations', 'Economy and foreign relations', 'What does the country need from its neighbors? Which treaties, trade ties, or rivalries shape its choices?'],
  ]),
  template('region', 'Places and life', 'Region dossier', [
    ['extent', 'Boundaries and jurisdictions', 'What defines the region? Does it sit within one country or stretch across several?'],
    ['landscape', 'Terrain, climate, and seasons', 'Describe the land and waters. When do roads close, rivers flood, or harvests begin?'],
    ['settlements', 'Settlements and routes', 'Name the hubs, landmarks, and routes. How long does travel between them take?'],
    ['identity', 'Regional identity', 'What distinguishes local speech, livelihoods, and customs from those of neighboring regions?'],
    ['pressures', 'Local pressures', 'Which resources, disputes, or changes bring this region into the story?'],
  ]),
  template('location', 'Places and life', 'Location dossier', [
    ['placement', 'Place in the world', 'Where is it, how do people reach it, and who controls entry?'],
    ['landmarks', 'Landmarks and layout', 'Which sightlines, entrances, and landmarks recur on screen?'],
    ['atmosphere', 'Life and atmosphere', 'Who lives here? How does it look and sound at different hours?'],
    ['stakes', 'Story significance', 'What happened here, and what could be lost?'],
  ]),
  template('species', 'Places and life', 'Species and ecology', [
    ['identity', 'Traits and habitat', 'What distinguishes this life-form, and where does it thrive?'],
    ['cycle', 'Life cycle and ecology', 'Describe its food web, habits, seasonal rhythms, and vulnerabilities.'],
    ['people', 'Relationship to people', 'How do communities depend on, protect, or misunderstand it?'],
  ]),
  template('faction', 'Societies', 'Faction dossier', [
    ['purpose', 'Mandate and agenda', 'What does the faction publicly promise, and what does it privately want?'],
    ['structure', 'Leadership and membership', 'Who makes decisions? How does someone join or leave?'],
    ['reach', 'Resources and territory', 'What can the faction actually influence?'],
    ['relations', 'Allies, rivals, and fractures', 'Which relationships or internal divisions could change the balance?'],
  ]),
  template('government', 'Societies', 'Government and law', [
    ['authority', 'Authority and succession', 'Where does legitimacy come from? How does power change hands?'],
    ['law', 'Law and enforcement', 'Who writes, enforces, and challenges the rules?'],
    ['rights', 'Rights and inequalities', 'Who is protected, who is excluded, and how does that shape everyday life?'],
  ]),
  template('politics', 'Societies', 'Politics and diplomacy', [
    ['issue', 'Political question', 'What decision is being fought over, where, and by when?'],
    ['interests', 'Players and interests', 'Which leaders, factions, and constituencies want which outcome? Who speaks for whom?'],
    ['leverage', 'Power and leverage', 'Who has formal authority, and who can actually change the outcome?'],
    ['diplomacy', 'Alliances and negotiations', 'What bargains, treaties, obligations, or red lines shape the negotiations?'],
    ['stakes', 'Consequences for the cast', 'Whose life changes if each side wins? In which scene or episode will we see the result?'],
  ]),
  template('culture', 'Societies', 'Culture and daily life', [
    ['values', 'Values and divisions', 'What do people celebrate or argue about within this community?'],
    ['customs', 'Daily customs', 'Describe food, clothing, work, hospitality, and rites of passage.'],
    ['expression', 'Art and visual identity', 'Which motifs, performances, or spaces express belonging?'],
    ['change', 'Change across generations', 'Which practices are new, fading, contested, or borrowed?'],
  ]),
  template('religion', 'Societies', 'Faith and ritual', [
    ['beliefs', 'Beliefs and traditions', 'What is sacred? Which interpretations compete?'],
    ['practice', 'Practice and observance', 'Describe a festival, private ritual, taboo, or calendar of observances.'],
    ['institutions', 'People and institutions', 'Who tends the tradition, and how does it intersect with power?'],
  ]),
  template('economy', 'Societies', 'Economy and trade', [
    ['livelihood', 'Livelihoods and exchange', 'How do people earn, barter, pay, and owe?'],
    ['supply', 'Resources and trade routes', 'Trace a vital commodity from its source to its users.'],
    ['scarcity', 'Scarcity and leverage', 'Who controls supply, and what happens when it is disrupted?'],
  ]),
  template('language', 'Societies', 'Language and glossary', [
    ['speech', 'Language and register', 'Who speaks it? What changes with rank, region, or intimacy?'],
    ['names', 'Naming conventions', 'Record names, titles, honorifics, and how they are used.'],
    ['lexicon', 'Glossary and pronunciation', 'List each term, its reading, meaning, and an example in dialogue.'],
  ]),
  template('technology', 'Societies', 'Technology and infrastructure', [
    ['capabilities', 'Capabilities and access', 'Which tools are commonplace, regulated, rare, or lost?'],
    ['systems', 'Everyday systems', 'How do people travel, communicate, build, heal, and get power?'],
    ['failures', 'Dependencies and failures', 'What breaks down, who repairs it, and who gets left out?'],
  ]),
  template('calendar', 'History and lore', 'Calendar and chronology', [
    ['reckoning', 'Dating system', 'Define years, seasons, eras, and how dates appear in dialogue.'],
    ['eras', 'Major eras', 'Place each era in order and record the transition between eras.'],
    ['anchors', 'Timeline anchors', 'What events, ages, and travel intervals must stay fixed?'],
  ]),
  template('event', 'History and lore', 'Historical event', [
    ['worldEventId', 'World timeline event', 'Link this history to its event on the shared chronology.'],
    ['when', 'Date and place', 'When and where did it happen? How certain is the date?'],
    ['causes', 'Causes and participants', 'Who set the event in motion, and what did they want?'],
    ['turn', 'What happened', 'Record the sequence and decisive turning point.'],
    ['legacy', 'Aftermath and competing accounts', 'Who gained or lost, and how is the event remembered?'],
  ]),
  template('legend', 'History and lore', 'Myth or legend', [
    ['telling', 'The story people tell', 'Write the version a child might hear.'],
    ['variants', 'Origins and variants', 'Who tells it differently, and why?'],
    ['kernel', 'Hidden truth', 'What really happened, and what evidence could reveal it?'],
  ]),
  template('figure', 'History and lore', 'Historical figure', [
    ['castId', 'Cast profile', 'Link this person to their production cast profile.'],
    ['backstory', 'Backstory', 'Write the experiences, relationships and choices that shaped this person before the current story.'],
    ['availableFrom', 'Exists from event', 'Optional birth or origin event on the world timeline.'],
    ['identity', 'Identity and era', 'Record names, dates, affiliations, and the role this figure played.'],
    ['deeds', 'Defining choices', 'Which decisions changed the world? At whose expense?'],
    ['legacy', 'Legacy and reputation', 'Which relics, institutions, or arguments survive them?'],
  ]),
  template('relic', 'History and lore', 'Relic or key object', [
    ['backstory', 'Backstory', 'Trace this item from its origin through its owners and the events that gave it meaning.'],
    ['availableFrom', 'Exists from event', 'Optional creation event on the world timeline.'],
    ['design', 'Appearance and provenance', 'How is it identified, who made it, and for what purpose?'],
    ['function', 'Function and constraints', 'What can it do, what does it cost, and why is it valuable?'],
    ['custody', 'Chain of custody', 'Trace its owners, whereabouts, and last confirmed appearance.'],
  ]),
  template('revelation', 'Continuity', 'Secret and reveal', [
    ['truth', 'Writers’ truth', 'What is actually true behind the mystery?'],
    ['knowledge', 'Who knows what', 'Separate what the audience, cast, and factions know at each stage.'],
    ['clues', 'Clues and misdirection', 'Where is each clue planted and how can it be reinterpreted?'],
    ['payoff', 'Reveal and fallout', 'When is the truth disclosed, and whose choices does it change?'],
  ]),
  template('plot_device', 'Continuity', 'Plot device', [
    ['rule', 'Dramatic rule', 'What pattern can the audience learn to recognize?'],
    ['cadence', 'When it recurs', 'Place its setup and returns in a season, arc or recurring scene.'],
    ['clues', 'What the audience sees', 'Describe the image, line or choice a viewer could point to on screen.'],
    ['payoff', 'Payoff and consequences', 'What changes when the pattern pays off? Which question stays open?'],
    ['predictions', 'Prediction and reaction prompt', 'Give viewers a specific question with competing readings and evidence.'],
    ['fanfic', 'Fan fiction opening', 'Whose untold experience could a fan explore within the established lore?'],
  ]),
  template('mystery', 'Continuity', 'Mystery', [
    ['question','Audience question','What can the audience ask after the first clue?'],
    ['clueBeat','First clue on the timeline','Choose the scene that plants the question.'],
    ['laterClues','Later clues on the timeline','Select the later clue events. MCP accepts event IDs separated by whitespace.'],
    ['revealBeat','Reveal on the timeline','Choose the scene where the audience learns the answer.'],
    ['evidence','Clues on screen','What can a viewer actually see or hear?'],
    ['readings','Competing explanations','Which interpretations fit those clues?'],
    ['solvable','Earliest fair solve','At which scene or episode could a viewer work out the answer, and why?'],
    ['answer','Writers’ answer','Record the working solution and how the reveal changes an earlier scene.'],
    ['untold','Untold story','Which experience can a fan explore once the mystery is solved?'],
  ]),
  template('canon', 'Continuity', 'Continuity record', [
    ['fact', 'Continuity fact', 'State the fact that future scripts, boards, or designs must respect.'],
    ['appearances', 'Evidence and appearances', 'Record episode, scene, shot, or design references.'],
    ['conflicts', 'Contradictions and decisions', 'Record the discrepancy, ruling, and any approved change.'],
    ['questions', 'Open questions', 'Which decisions are still open, and what would settle them?'],
  ]),
];

export const bibleStatuses = ['Draft', 'Canon', 'Superseded'] as const;
export function linkedEventIds(value = ''): string[] {
  return value.trim().split(/\s+/).filter(Boolean);
}
export type BibleStatus = typeof bibleStatuses[number];
export type BibleEntry = {
  id: string; templateId: string; title: string; status: BibleStatus;
  source: string; fields: Record<string, string>; relatedIds: string[]; revision: number;
  /** The series the entry belongs to (it may be shown in another series of the same shared universe). */
  seriesId?: string;
};
export function getBibleTemplate(id: string) {
  const match = bibleTemplates.find(item => item.id === id);
  if (!match) throw new Error('Unknown world bible template: ' + id);
  return match;
}
