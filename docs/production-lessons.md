# Production lessons

Notes from taking one episode through the studio from blocking to a mastered film: about three and a half
minutes, six shots, thirty spoken lines, a sword duel in the rain, on a fixed budget of 100 USD for generation.
Each lesson below cost a take, a render or a review pass to learn. They are written as rules you can apply.

## Budget

- Every generated take costs money, and a bad take costs the same as a good one. Compile the prompt and look at
  it (a dry run sends nothing) before paying for a take.
- Read the Shot list page (`/shots`, or the MCP tool `get_shot_list`) before the first take. It shows every
  pass of every shot with its prompt, its reference pictures and its price at each picture size, and the total
  for one take of everything. Budget for more than one take a shot: this production averaged about four.
- Export and watch the 3D guide video before generating. If the blocking is wrong in the guide, the take will be
  wrong too.
- Keep a running total. On this production most of the budget went on re-takes of shots whose first prompt
  allowed an error that a sentence would have prevented.
- When the budget is gone, stop generating and fix what you can in the edit (see "Fixing it in the edit").

## Prompts that prevent falsehoods

A video model fills every gap in a prompt with something plausible, and plausible is often wrong. The fix is to
state what is true for the whole shot in the shot's continuity note, which the compiler puts into every part of
the prompt.

- **Count the props.** "Two swords in the whole scene, one per man, each in its owner's hand." Without a count
  the model drew a sword in the hand and a second hilt in the scabbard.
- **Say what is empty.** "The scabbard at his left hip is empty: a plain open scabbard mouth with no hilt and no
  guard on it."
- **Say what a cut does not show.** "A close view of one face shows that man only, with no sword, hilt or hand
  in frame." "A cut that does not name a sword shows none."
- **Give sides as the camera sees them.** "Left hip" is not enough: the model mirrored a figure and put the
  scabbard on the right hip in two cuts. Add the view: "when a man faces the camera his scabbard is on the
  picture-right side of his body; seen from behind it is on the picture-left. Nothing hangs at his right hip."
- **Fix screen positions.** "Shiro stands on the left by the gate pillar, Kuro on the right, ten paces apart."
  Repeat the positions for each camera cut.
- **Pin anything that can drift between cuts.** Hair length ("the same length from every angle"), a staff's
  wood and thickness, which sleeve is cut and from which beat, where a dropped sword lies.
- **Hold positions across cuts.** "Across a cut the two men stay where the cut before left them; the distance
  between them changes only when a beat says a man steps or lunges."
- **State the weather and the ground in every shot.** "No rain falls in any cut." "Flat paving, with no steps
  under or beside them."
- **Describe restraint if you want it.** A soaked scarf "hangs straight down his back and only swings a little"
  stops the model from drawing a flying cape.

## Reference pictures

- Attach only the character sheets of people who are in the shot. A sheet for someone who is not there invites
  that person into the frame.
- Attach the environment picture for the shot's own time of day. A night picture attached to a dawn shot brings
  the rain back.
- A painted background plate per camera angle keeps the location stable across cuts.
- Start each new take from where the previous clip ended: same positions, same props in the same hands.

## Reviewing a take

- Review every take against its guide before accepting it. Check the first and last frames against the clips on
  either side.
- Do not judge from thumbnails. Crop to the character, tile consecutive frames, and look at hips and hands at
  about four times size. Wrong-hip scabbards and a stray blade were invisible at contact-sheet size.
- Use a second reviewer who has not seen the prompt. On this production an independent pass over the finished
  film found three shots with a scabbard on the wrong side after the film had been called finished.
- Look for held drawings: a figure frozen in a run pose that slides across the ground.
- Write down what the majority of shots show (which hip, which hand, which sleeve) and flag departures from
  that, not from the prompt.

## Fixing it in the edit

When a re-take is not possible, some errors can still be removed.

- **Reframe.** Enlarging a shot by 1.35 to 1.45 times and choosing the fixed point pushed a wrong-side scabbard
  out of frame in three shots. The shot gets a little softer; that is better than a visible error.
- **Camera moves on still shots.** The editor's clips have no transform, so slow pushes of 3 to 5 percent, a few
  pull-backs and sideways drifts were rendered into copies of the takes. Keep them slow and leave action shots
  alone.
- **Never run a move across a dissolve.** During a dissolve the editor keeps playing the outgoing clip's source
  past its end. A move that stops at the clip's end makes the outgoing picture pop back at the first frame of
  the dissolve.
- **Check every picture change by machine.** Compare the scene-change score of each frame against the previous
  revision to find jumps inside shots, and compare the brightness of the frame's borders to find black edges.
  Both checks found problems the eye had passed.

## Sound

- **Voices first.** Measure every spoken line against effects and score together and aim for the voice to sit
  about 10 dB above them. Listening is not enough when a bed is steady: measure.
- **Duck beds smoothly.** Sink ambience over about one second before a line and bring it back over about one
  and a half seconds after. Under dialogue, replace bright rain with a low-passed copy so it reads as a soft
  hiss and not as noise fighting the consonants.
- **One step sound per visible footfall.** Footfalls taken from the animation data over-count: the picture had
  55 real landings where the data suggested 74. Place steps from the frames, and remove them where a foot stays
  planted or a drawing is held.
- **Limited animation moves the landing.** A shot drawn on threes or fours lands a foot when it appears in a new
  place; allow a few frames either way and check the frame, not the keyframe time.
- **Read the mastering result after every render.** On this production a 0.4 second sound stacked on a loud
  moment made the finished film 1.5 LU quieter, because one peak over the ceiling turned the whole programme
  down. Mastering now holds the target by limiting the peak, and the job result says whether the target was
  met (`targetMet`) with the loudness before and after: look at it.

## Subtitles

- Build subtitles from the dialogue cues in the cut: they already carry the text and the film time.
- Split long lines at pauses found in the voice recording (silence detection), not at even intervals.
- Keep to two lines per block and about 42 characters per line. Translate on-screen titles in the translated
  file only.

## Working with agents

- Give each agent its own files. Two agents editing one file lose work.
- Have agents report what they ran and what they could not check, and verify a sample yourself before accepting
  a report.
- An agent cannot hear. Sound decisions made by an agent must rest on measurements (levels, onsets, silence),
  and the report must say so.
- Keep keys out of prompts, logs, URLs and the database. The studio reads a key only at the moment it puts it in
  a request header; keep it that way when adding a provider.
