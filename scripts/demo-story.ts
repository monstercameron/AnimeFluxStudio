// What the demo's Writers' room says. The production this demo is a copy of ("The Gate of Two Rains")
// was written straight into scenes, so its story outline was left empty. scripts/build-demo.ts writes
// this outline into its own copy of the database; the real project is never changed.
//
// Everything here restates the script, the world bible and the timeline the project already has.

export const DEMO_STORY = {
  title: 'The Gate of Two Rains',
  synopsis: [
    'Ten years ago, soldiers of House Takamura burned a hillside sword school and killed its master, Genzai. He had raised twin boys there and given them twin katana forged from one bar of steel, Kurenai and Aoi, with one condition: the blades never meet in anger.',
    'The fire split the twins. Kuro ran into the rain and became a wandering swordsman who wrote letters that came back unopened. Shiro stayed, took the Takamura name, and learned to kneel so that one of them would live.',
    'Tonight Lord Takamura sleeps in the temple above the Horai gate, and Kuro has come up the cedar stairs to kill him. Shiro is the sworn blade standing in the gateway. They talk for the first time in ten years, and neither will step aside. They fight from the gate into the bamboo courtyard, and Kuro cuts his brother down to one knee.',
    'In the wet steel of Aoi, Shiro sees the summer morning when they made the promise. He walks back to his mark for one last draw, and at the last instant he lowers his sword. Kuro\'s cut is already moving. Shiro dies in his brother\'s arms with his blade clean, having kept the promise for both of them. Kuro lays Aoi on his brother\'s chest and walks away from the gate, not through it.',
  ].join('\n\n'),
  plotlines: [
    {
      title: 'The gate',
      outline:
        'Kuro climbs to the Horai gate to kill Lord Takamura for burning the dojo. Shiro holds the gate because if the lord dies the house falls and the valley goes to war. The plot ends when Kuro turns away from the gate with the lord still alive behind it.',
    },
    {
      title: 'Brothers',
      outline:
        'Two boys raised as sons by the same master, split by the fire. One ran and one stayed, and each thinks the other chose wrong. Every line at the gate is an old argument: the letters, the name, who watched and who left. It ends with Shiro sending Kuro home.',
    },
    {
      title: 'The first form',
      outline:
        'The sword itself tells the story. Kuro strikes first and low; Shiro waits and holds the middle guard. Genzai named the blades for those habits. The duel is their childhood sparring played for real, down to the corrections they call out between strikes.',
    },
  ],
  subplots: [
    {
      title: 'The letters',
      outline:
        'Kuro wrote for ten years. Every letter came back unopened, stamped with the Takamura crest. Shiro never saw one. It is the first thing either of them says, and neither learns the truth of it before the end.',
      parents: ['Brothers'],
    },
    {
      title: 'One old man',
      outline:
        'To the valley Genzai was one old man with a school a rival house might use. To the twins he was their father. Shiro argues the first to hold the gate; Kuro answers with the second and the fight begins.',
      parents: ['The gate', 'Brothers'],
    },
  ],
  /** Which plots the existing timeline events belong to, by event title. */
  timelinePlots: {
    'The promise of the twin blades': ['The first form', 'Brothers'],
    'The burning of the dojo': ['The gate', 'Brothers'],
    'The duel at the Horai gate': ['The gate', 'Brothers', 'The first form'],
  } as Record<string, string[]>,
};
