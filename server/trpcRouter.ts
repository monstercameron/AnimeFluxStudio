import { initTRPC, TRPCError } from '@trpc/server';
import path from 'node:path';
import { createLogger, writeEntry } from './logger';
import { clearFinished, getJob, listQueue, queueVersion } from './jobs';
import {
  addLine,
  addShotToScene,
  attachShot,
  createScene,
  deleteLine,
  deleteScene,
  fitShotToDialogue,
  getBoard,
  getScene,
  moveLine,
  moveScene,
  placeOfShot,
  replaceScript,
  SceneError,
  scenesVersion,
  updateLine,
  updateScene,
  voiceLines,
  addLineAtTime,
} from './scenes';
import { scrub, scrubText, type LogError } from '../src/core/logShape';
import { z } from 'zod';
import {
  checkKey,
  checkVoiceService,
  cloneVoiceFromSamples,
  deleteAccountVoice,
  deleteAudioTrack,
  updateAudioTrack,
  AudioTrackError,
  designVoicePreviews,
  generateSoundEffectOrMusic,
  generateVoiceLine,
  getVoiceAccount,
  getVoiceServiceStatus,
  listVoiceCatalog,
  lockDrama3VoiceAnchor,
  saveAudioBuffer,
  saveDesignedVoice,
  synthesizeSpeech,
  VoiceServiceError,
} from './audioEngine';
import { synthesizeWithDrama3 } from './drama3Engine';
import { forgetTypedKey, getDefaults, KeyFileProblem, restoreDefaults, saveDefaults, setKeyFile, setTypedKey, stopUsingKeyFile } from './settings';
import {
  checkServiceKey,
  forgetServiceKey,
  getServiceKeyStatus,
  replaceServiceKey,
  ServiceKeyError,
  stopServiceKeyFile,
  useServiceKeyFile,
} from './serviceKeys';
import {
  AUDIO_FORMATS,
  IMAGE_METHODS,
  IMAGE_QUALITIES,
  SHEET_SIZES,
  SOUND_LENGTH,
  SOUND_MODELS,
  SPEECH_MODELS,
  VIDEO_MODELS,
  VIDEO_RESOLUTIONS,
  VOICE_DESIGN_MODELS,
  type StudioDefaults,
} from '../src/core/studioSettings';
import {
  buildCharacterSheetPrompt,
  buildConceptViewPrompt,
  generateCharacterSheetViaOpenAI,
  generateConceptViewViaOpenAI,
  launchLocalChatGPTDesktop,
  saveConceptImageBuffer,
  saveSheetImageBuffer,
} from './characterCreator';
import { AnimeFluxDB, ConceptViewSlot } from './db';
import { encodeScreeningFramesToMp4, getExportsDir } from './videoExporter';
import { listBackgroundPlates, saveBackgroundPlates } from './backgroundPlates';
import { generateAnimeVideo, getLocalH3Status, promoteVideoDraft, resolveShotReferenceImages, syncVideoRender, VideoBackendId } from './videoGenerator';
import { buildShotBreakdown } from './shotBreakdown';
import { getPresetPose } from '../src/core/poses';
import { loadStory, saveStory, storySchema } from './story';
import { galleryCatalog, GalleryError, setGalleryNote } from './galleryCatalog';
import {galleryAudioRecipe} from './audioRecipe';
import { inspectClip,inspectAudio,renderSequence,loadCut,saveCut,cutRevision } from './sequence';
import { sequenceSchema } from '../src/core/sequence';
import {exportSettings,startSequenceJob,getSequenceJob,listSequenceJobs,cancelSequenceJob} from './sequenceJobs';
import {listEpisodeCuts,createEpisodeCut} from './sequence';
import {withMixWindow} from './sequenceMix';
import {reviewProxy,colorReviewSource} from './reviewProxy';
import {dialogueReport,reportFilters} from './dialogueReport';
import {balanceInput,dialogueBalance} from './dialogueBalance';
import {loudnessWindow,measureEpisodeWindow} from './episodeLoudness';
import {stemRoles} from '../src/core/sequenceAudio';
import {cueSchema} from '../src/core/sequenceAudio';
import {availableTakes,cueFromTake,swapDialogueTake,recordingInput,importVoiceRecording,takesForLine,selectRecordingInput,chooseLineRecording} from './episodeTakes';
import {audioWindow,analyzeAudio} from './audioAnalysis';
import {audioPeaksInput,beatDetectInput,detectAudioBeats,detectAudioSilences,extractAudioPeaks,silenceDetectInput} from './audioIntelligence';
import {analyzeVideoScopes,detectVideoCuts,extractVideoFilmstrip,videoCutsInput,videoFilmstripInput,videoScopesInput} from './videoScopes';
import {auditSequenceWithCachedTranscripts,getTranscriptsForPaths,sttProviderSchema,transcribeMedia,transcribeMediaInput,transcribeSequenceMedia} from './transcript';
import {applySatsueiLookToSequence,listSatsueiLookPresets,matchSequenceShotGrades,satsueiLookPresetIdSchema} from './satsueiGrading';
import {auditV2vTake,auditV2vTakeInput} from './renderQaGate';
import {episodePlanInput,planEpisodeBudgetAndPacing} from './episodePlanner';
import {installGoogleFont,installGoogleFontInput,listInstalledFonts,searchGoogleFonts,searchGoogleFontsInput} from './fonts';
import {createTitleCard,createTitleCardInput} from './titleCards';
import {exportSequenceSrt,exportSequenceSrtInput,inspectContainerTracks,inspectContainerTracksInput,muxContainerTracks,muxContainerTracksInput} from './containerTracks';
import {generateLocationPlateInput,generateLocationPlateMuse2,generateMasterStyleKeyframe,generateMasterStyleKeyframeInput,getStyleBible,setStyleBible,setStyleBibleInput} from './styleBible';
import {runSceneV2vChain,runSceneV2vChainInput} from './sceneV2vChain';
import {preflightEpisodeMaster,preflightEpisodeMasterInput} from './masterQcGate';
import {analyzeSavedSequencePacing,analyzeSequencePacingInput,analyzeVideoFilePacing,listPacingPresets} from './pacing';
import {cleanAudioAsset,cleanAudioAssetInput,layerSfxDesign,layerSfxDesignInput,masterAudioStereoOrSurround,masterAudioStereoOrSurroundInput} from './audioMasteringPro';
import {detachClipSound} from './detachSound';
import {variationInput,createSoundVariation} from './soundVariation';
import {placeholderInput,createPlaceholder,replacePictureInput,replacePicture} from './picturePlaceholder';
import { BibleError, bibleCreateSchema, bibleUpdateSchema, bibleVersionSchema, createBibleEntry, deleteBibleEntry, listBibleEntries, updateBibleEntry } from './worldBible';
import {
  defaultShotId,
  getActiveSeries,
  inList,
  listSeries,
  listUniverses,
  renameSeries,
  scopeOf,
  SeriesError,
  setActiveSeries,
  setSeriesSharing,
  setSeriesUniverse,
} from './series';
import type { BoneName, CameraPresetId, PropId, ShotState } from '../src/core/types';

export interface TrpcContext {
  db: AnimeFluxDB;
}

// isDev off: error replies carry the message only, never a stack trace with this computer's folder names
const base = initTRPC.context<TrpcContext>().create({ isDev: false });
const trpcLog = createLogger('trpc');

/**
 * Every call is logged with its duration. Mutations at info; queries at debug (the studio polls)
 * unless slow. Failures at warn, or error when the server itself broke. Only the names of input
 * fields are logged, never their values: some carry keys.
 */
const logged = base.middleware(async ({ path, type, next, getRawInput }) => {
  if (path === 'clientLogs') return next();
  const start = performance.now();
  const result = await next();
  const ms = Math.round(performance.now() - start);
  let inputFields: string[] | undefined;
  if (type === 'mutation') {
    const raw = await getRawInput().catch(() => undefined);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) inputFields = Object.keys(raw);
  }
  const data = { type, ms, inputFields };
  if (result.ok) {
    if (type === 'mutation' || ms > 1000) trpcLog.info(path, data);
    else trpcLog.debug(path, data);
  } else {
    const code = result.error.code;
    const err = result.error.cause ?? result.error;
    if (code === 'INTERNAL_SERVER_ERROR') trpcLog.error(`${path}.failed`, err, { ...data, code });
    else trpcLog.warn(`${path}.refused`, { ...data, code, message: result.error.message });
  }
  return result;
});

const t = { router: base.router, procedure: base.procedure.use(logged) };

const clientEntrySchema = z.object({
  time: z.string().max(40),
  level: z.enum(['debug', 'info', 'warn', 'error']),
  area: z.string().max(60),
  event: z.string().max(120),
  message: z.string().max(4000).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  durationMs: z.number().optional(),
  error: z
    .object({ name: z.string().max(200), message: z.string().max(4000), stack: z.string().max(8000).optional(), code: z.string().max(80).optional() })
    .optional(),
  series: z.string().max(80).optional(),
});

const boneNameSchema = z.enum([
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'leftUpperArm',
  'leftLowerArm',
  'rightUpperArm',
  'rightLowerArm',
  'leftUpperLeg',
  'leftLowerLeg',
  'rightUpperLeg',
  'rightLowerLeg',
  'leftHand',
  'rightHand',
  'leftFoot',
  'rightFoot',
]);

const bibleProcedure = t.procedure.use(async ({ next }) => {
  const result = await next();
  if (!result.ok && result.error.cause instanceof BibleError) {
    const cause = result.error.cause;
    throw new TRPCError({ code: cause.code, message: cause.message, cause });
  }
  return result;
});

/** Series calls say what went wrong in words the studio can show as they are. */
const seriesProcedure = t.procedure.use(async ({ next }) => {
  const result = await next();
  if (!result.ok && result.error.cause instanceof SeriesError) {
    const cause = result.error.cause;
    throw new TRPCError({ code: cause.code, message: cause.message, cause });
  }
  return result;
});

/** Scene calls say what went wrong in words the studio can show as they are. */
const sceneProcedure = t.procedure.use(async ({ next }) => {
  const result = await next();
  if (!result.ok && result.error.cause instanceof SceneError) {
    const cause = result.error.cause;
    throw new TRPCError({ code: cause.code, message: cause.message, cause });
  }
  return result;
});

const lineKindSchema = z.enum(['action', 'dialogue', 'sound']);
const lineInputSchema = z.object({
  kind: lineKindSchema,
  text: z.string().max(4000),
  characterId: z.string().min(1).nullable().optional(),
  direction: z.string().max(400).optional(),
  shotId: z.string().min(1).nullable().optional(),
});

const audioProviderSchema = z.enum(['fish-drama3', 'elevenlabs', 'local-openai-tts', 'local-sapi']);

const assignVoiceSchema = z.object({
  characterId: z.string().min(1),
  provider: audioProviderSchema,
  voiceId: z.string().min(1),
  voiceName: z.string().min(1),
  /** Empty: speak with the speech model chosen in Settings. */
  modelId: z.string().default(''),
  /** Left out: start from the defaults in Settings. */
  stability: z.number().min(0).max(1).optional(),
  similarityBoost: z.number().min(0).max(1).optional(),
  style: z.number().min(0).max(1).default(0.25),
  speed: z.number().min(0.5).max(2.0).default(1.0),
  localBaseUrl: z.string().default('http://127.0.0.1:8880/v1'),
});

/** A voice as it is saved for a cast member, starting from the defaults in Settings where nothing was chosen. */
function voiceRecord(input: z.infer<typeof assignVoiceSchema>) {
  const defaults = getDefaults();
  return {
    ...input,
    stability: input.stability ?? defaults.stability,
    similarityBoost: input.similarityBoost ?? defaults.similarity,
    updatedAt: Date.now(),
  };
}

/** Gives a freshly designed or cloned ElevenLabs voice to a cast member with the default settings. */
function assignNewVoice(db: AnimeFluxDB, characterId: string, voiceId: string, voiceName: string) {
  db.upsertCharacterVoice(voiceRecord(assignVoiceSchema.parse({ characterId, provider: 'elevenlabs', voiceId, voiceName })));
}

const choiceIds = (choices: Array<{ id: string }>) => z.string().refine((id) => choices.some((c) => c.id === id), 'That is not one of the choices.');

const studioDefaultsPatch = z
  .object({
    speechModel: choiceIds(SPEECH_MODELS),
    stability: z.number().min(0).max(1),
    similarity: z.number().min(0).max(1),
    audioFormat: choiceIds(AUDIO_FORMATS),
    voiceDesignModel: choiceIds(VOICE_DESIGN_MODELS),
    soundModel: choiceIds(SOUND_MODELS),
    effectLengthSec: z.number().min(SOUND_LENGTH.min).max(SOUND_LENGTH.max),
    musicLengthSec: z.number().min(SOUND_LENGTH.min).max(SOUND_LENGTH.max),
    promptInfluence: z.number().min(0).max(1),
    builtInVoices: z.boolean(),
    imageMethod: choiceIds(IMAGE_METHODS),
    imageModel: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,79}$/, 'Use the model’s name as OpenAI writes it, such as gpt-image-1.'),
    imageQuality: choiceIds(IMAGE_QUALITIES),
    sheetSize: choiceIds(SHEET_SIZES),
    openaiBaseUrl: z.union([z.literal(''), z.string().trim().url().regex(/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$))/i, 'Start the address with https://. Plain http:// is only accepted for an address on this computer, because the key travels with every request.')]),
    videoModel: choiceIds(VIDEO_MODELS),
    videoResolution: choiceIds(VIDEO_RESOLUTIONS),
  })
  .partial();

const keyedServiceSchema = z.enum(['openai', 'fal']);

/** OpenAI and fal.ai key changes say what went wrong in words the page can show as they are. */
async function keyCall<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ServiceKeyError || err instanceof KeyFileProblem) throw new TRPCError({ code: 'BAD_REQUEST', message: err.message });
    throw err;
  }
}

/** Runs a voice or sound call and turns its failure into a message the page can show as it is. */
async function voiceCall<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof TRPCError) throw err;
    throw new TRPCError({
      code: err instanceof VoiceServiceError && err.kind === 'not-connected' ? 'PRECONDITION_FAILED' : 'BAD_REQUEST',
      message: err instanceof Error ? err.message : 'Something went wrong. Try again.',
    });
  }
}

export const appRouter = t.router({
  /** The browser's batched log entries, scrubbed again and written alongside the server's. */
  clientLogs: t.procedure
    .input(z.object({ entries: z.array(clientEntrySchema).max(100) }))
    .mutation(({ input }) => {
      for (const e of input.entries) {
        writeEntry({
          time: e.time,
          level: e.level,
          source: 'client',
          area: scrubText(e.area),
          event: scrubText(e.event),
          message: e.message === undefined ? undefined : scrubText(e.message),
          data: e.data ? (scrub(e.data) as Record<string, unknown>) : undefined,
          durationMs: e.durationMs,
          error: e.error ? (scrub(e.error) as LogError) : undefined,
          series: e.series,
        });
      }
      return { ok: true, written: input.entries.length };
    }),
  analyzeAudio:t.procedure.input(audioWindow).query(({input})=>analyzeAudio(input)),
  analyzeVideoScopes:t.procedure.input(videoScopesInput).query(({input})=>analyzeVideoScopes(input)),
  detectVideoCuts:t.procedure.input(videoCutsInput).query(({input})=>detectVideoCuts(input)),
  extractVideoFilmstrip:t.procedure.input(videoFilmstripInput).query(({input})=>extractVideoFilmstrip(input)),
  getMediaTranscripts:t.procedure.input(z.object({paths:z.array(z.string()).max(300)})).query(({ctx,input})=>getTranscriptsForPaths(ctx.db.raw,input.paths)),
  transcribeMedia:t.procedure.input(transcribeMediaInput).mutation(({ctx,input})=>transcribeMedia(ctx.db.raw,input)),
  transcribeSequence:t.procedure.input(z.object({
    sequence:sequenceSchema,
    provider:sttProviderSchema.optional(),
    language:z.string().trim().min(2).max(16).optional(),
    keyterms:z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    force:z.boolean().optional(),
    padSec:z.number().min(0).max(2).optional(),
  })).mutation(({ctx,input:{sequence,...opts}})=>transcribeSequenceMedia(ctx.db.raw,sequence,opts)),
  auditSequenceDialogue:t.procedure.input(z.object({sequence:sequenceSchema,padSec:z.number().min(0).max(2).optional()})).mutation(({ctx,input})=>auditSequenceWithCachedTranscripts(ctx.db.raw,input.sequence,input.padSec)),
  listSatsueiLooks:t.procedure.query(()=>listSatsueiLookPresets()),
  applySatsueiLook:t.procedure.input(z.object({
    sequence:sequenceSchema,
    lookPresetId:satsueiLookPresetIdSchema.optional(),
    target:z.enum(['master','clips']).default('master'),
    clipIds:z.array(z.string().uuid()).optional(),
    bloom:z.number().min(0).max(1).optional(),
    celSharpen:z.number().min(0).max(1).optional(),
    grain:z.number().min(0).max(1).optional(),
    vignette:z.number().min(0).max(1).optional(),
  })).mutation(({input:{sequence,...opts}})=>applySatsueiLookToSequence(sequence,opts)),
  matchSequenceShotGrades:t.procedure.input(z.object({
    sequence:sequenceSchema,
    referenceClipId:z.string().uuid().optional(),
    lookPresetId:satsueiLookPresetIdSchema.optional(),
    clipIds:z.array(z.string().uuid()).optional(),
    applyOpticalFinish:z.boolean().optional(),
    dryRun:z.boolean().optional(),
  })).mutation(({input:{sequence,...opts}})=>matchSequenceShotGrades(sequence,opts)),
  auditV2vTake:t.procedure.input(auditV2vTakeInput).mutation(({ctx,input})=>auditV2vTake(ctx.db.raw,input)),
  planEpisodeBudgetAndPacing:t.procedure.input(episodePlanInput).query(({ctx,input})=>planEpisodeBudgetAndPacing(ctx.db.raw,input)),
  searchGoogleFonts:t.procedure.input(searchGoogleFontsInput).query(({input})=>searchGoogleFonts(input)),
  installGoogleFont:t.procedure.input(installGoogleFontInput).mutation(({input})=>installGoogleFont(input)),
  listInstalledFonts:t.procedure.query(()=>listInstalledFonts()),
  createTitleCard:t.procedure.input(createTitleCardInput).mutation(({ctx,input})=>createTitleCard(ctx.db.raw,input)),
  inspectContainerTracks:t.procedure.input(inspectContainerTracksInput).query(({input})=>inspectContainerTracks(input)),
  exportSequenceSrt:t.procedure.input(exportSequenceSrtInput).mutation(({ctx,input})=>exportSequenceSrt(ctx.db.raw,input)),
  muxContainerTracks:t.procedure.input(muxContainerTracksInput).mutation(({ctx,input})=>muxContainerTracks(ctx.db.raw,input)),
  getStyleBible:t.procedure.input(z.object({episodeId:z.string().optional()}).optional()).query(({ctx,input})=>getStyleBible(ctx.db.raw,input?.episodeId)),
  setStyleBible:t.procedure.input(setStyleBibleInput).mutation(({ctx,input})=>setStyleBible(ctx.db.raw,input)),
  generateMasterStyleKeyframe:t.procedure.input(generateMasterStyleKeyframeInput).mutation(({ctx,input})=>generateMasterStyleKeyframe(ctx.db.raw,input)),
  generateLocationPlateMuse2:t.procedure.input(generateLocationPlateInput).mutation(({ctx,input})=>generateLocationPlateMuse2(ctx.db.raw,input)),
  runSceneV2vChain:t.procedure.input(runSceneV2vChainInput).mutation(({ctx,input})=>runSceneV2vChain(ctx.db,input)),
  preflightEpisodeMaster:t.procedure.input(preflightEpisodeMasterInput).query(({ctx,input})=>preflightEpisodeMaster(ctx.db.raw,input)),
  listPacingPresets:t.procedure.query(()=>listPacingPresets()),
  analyzeSequencePacing:t.procedure.input(analyzeSequencePacingInput).query(async ({ctx,input})=>input.path?await analyzeVideoFilePacing(input):await analyzeSavedSequencePacing(ctx.db.raw,input)),
  audioPeaks:t.procedure.input(audioPeaksInput).query(({input})=>extractAudioPeaks(input)),
  detectAudioSilences:t.procedure.input(silenceDetectInput).query(({input})=>detectAudioSilences(input)),
  detectAudioBeats:t.procedure.input(beatDetectInput).query(({input})=>detectAudioBeats(input)),
  detectEpisodeAudioSilences:t.procedure.input(silenceDetectInput.omit({path:true}).extend({sequence:sequenceSchema,stem:z.enum(stemRoles).optional()}))
    .mutation(({input:{sequence,stem,startSeconds,windowSeconds,noiseDb,minDurationSec}})=>withMixWindow(sequence,startSeconds,windowSeconds,(file,duration)=>
      detectAudioSilences({path:'episode mix',startSeconds,windowSeconds,noiseDb,minDurationSec},{file,duration}),stem)),
  detectEpisodeAudioBeats:t.procedure.input(beatDetectInput.omit({path:true}).extend({sequence:sequenceSchema,stem:z.enum(stemRoles).optional()}))
    .mutation(({input:{sequence,stem,startSeconds,windowSeconds,minBpm,maxBpm,fps}})=>withMixWindow(sequence,startSeconds,windowSeconds,(file,duration)=>
      detectAudioBeats({path:'episode mix',startSeconds,windowSeconds,minBpm,maxBpm,fps:fps ?? sequence.fps},{file,duration}),stem)),
  createSoundVariation:t.procedure.input(variationInput).mutation(({input})=>createSoundVariation(input)),
  createPicturePlaceholder:t.procedure.input(placeholderInput).mutation(({input})=>createPlaceholder(input)),
  replaceClipSource:t.procedure.input(replacePictureInput).mutation(({input})=>replacePicture(input)),
  prepareVideoReview:t.procedure.input(z.object({path:z.string()})).mutation(({input})=>reviewProxy(input.path)),
  colorReviewSource:t.procedure.input(z.object({path:z.string()})).mutation(({input})=>colorReviewSource(input.path)),
  detachClipSound:t.procedure.input(z.object({sequence:sequenceSchema,clipId:z.string().uuid(),role:cueSchema.shape.role})).mutation(({input})=>detachClipSound(input.sequence,input.clipId,input.role)),
  episodeDialogueReport:t.procedure.input(reportFilters.extend({sequence:sequenceSchema})).mutation(({ctx,input:{sequence,...filters}})=>dialogueReport(ctx.db.raw,sequence,filters)),
  episodeDialogueBalance:t.procedure.input(balanceInput).mutation(({ctx,input})=>dialogueBalance(ctx.db.raw,input)),
  episodeLoudness:t.procedure.input(loudnessWindow.extend({sequence:sequenceSchema})).mutation(({input:{sequence,...options}})=>measureEpisodeWindow(sequence,options)),
  analyzeEpisodeMix:t.procedure.input(audioWindow.omit({path:true}).extend({sequence:sequenceSchema,stem:z.enum(stemRoles).optional()}))
    .mutation(({input:{sequence,stem,startSeconds,windowSeconds,maxFreqHz,width}})=>withMixWindow(sequence,startSeconds,windowSeconds,(file,duration)=>
      analyzeAudio({path:'episode mix',startSeconds,windowSeconds,maxFreqHz,width},true,sequence.fps,{file,duration}),stem)),
  listEpisodeCuts:t.procedure.query(({ctx})=>listEpisodeCuts(ctx.db.raw)),
  episodeVoiceTakes:t.procedure.input(cueSchema.pick({shotTrackId:true,scriptLineId:true,characterId:true,text:true})).query(({ctx,input})=>availableTakes(ctx.db,input)),
  lineVoiceTakes:t.procedure.input(z.object({lineId:z.string()})).query(({ctx,input})=>takesForLine(ctx.db,input.lineId)),
  chooseLineRecording:t.procedure.input(selectRecordingInput).mutation(({ctx,input:p})=>chooseLineRecording(ctx.db,p.lineId,p.trackId,p.expectedCurrent)),
  importVoiceRecording:t.procedure.input(recordingInput).mutation(({ctx,input})=>importVoiceRecording(ctx.db,input)),
  cueFromVoiceTake:t.procedure.input(z.object({trackId:z.string(),at:z.number().nonnegative()})).mutation(async({ctx,input})=>{
    const cue=await cueFromTake(ctx.db,input.trackId,input.at);
    if(cue.role!=='dialogue')throw Error('Choose a dialogue recording.');
    return cue;
  }),
  replaceEpisodeTake:t.procedure.input(z.object({cue:cueSchema,trackId:z.string(),fitSlot:z.boolean().optional()})).mutation(async({ctx,input})=>swapDialogueTake(input.cue,await cueFromTake(ctx.db,input.trackId,input.cue.at),input.fitSlot)),
  createEpisodeCut:t.procedure.input(z.object({name:z.string().trim().min(1).max(120),episodeId:z.string().optional(),from:z.object({cutId:z.string().uuid().optional(),revision:z.number().int().nonnegative()}).optional()}))
    .mutation(({ctx,input})=>createEpisodeCut(ctx.db.raw,input.name,input.episodeId,input.from)),
  loadSequence:t.procedure.input(z.object({cutId:z.string().uuid().optional()}).optional()).query(({ctx,input})=>loadCut(ctx.db.raw,input?.cutId)),
  sequenceRevision:t.procedure.input(z.object({cutId:z.string().uuid().optional()})).query(({ctx,input})=>cutRevision(ctx.db.raw,input.cutId)),
  startSequenceExport:t.procedure.input(exportSettings.extend({sequence:sequenceSchema,cutId:z.string().uuid().optional()})).mutation(({ctx,input:{sequence,cutId,...settings}})=>{
    const saved=loadCut(ctx.db.raw,cutId);
    const revision=JSON.stringify(sequence)===JSON.stringify(saved.sequence)?saved.revision:null;
    return startSequenceJob(ctx.db,sequence,revision,settings,'studio',cutId);
  }),
  getSequenceExport:t.procedure.input(z.string().uuid()).query(({ctx,input})=>getSequenceJob(ctx.db.raw,input)),
  listSequenceExports:t.procedure.input(z.object({cutId:z.string().uuid().nullable().optional()}).optional()).query(({ctx,input})=>listSequenceJobs(ctx.db.raw,20,input?.cutId)),
  cancelSequenceExport:t.procedure.input(z.string().uuid()).mutation(({ctx,input})=>cancelSequenceJob(ctx.db.raw,input)),
  saveSequence:t.procedure.input(z.object({cutId:z.string().uuid().optional(),revision:z.number().int().nonnegative(),sequence:sequenceSchema})).mutation(({ctx,input})=>saveCut(ctx.db.raw,input.revision,input.sequence,input.cutId)),
  inspectClip:t.procedure.input(z.object({path:z.string()})).query(({input})=>inspectClip(input.path)),
  audioGenerationSettings:t.procedure.input(z.object({path:z.string()})).query(({input})=>galleryAudioRecipe(input.path)),
  inspectAudio:t.procedure.input(z.object({path:z.string()})).query(({input})=>inspectAudio(input.path)),
  renderSequence:t.procedure.input(z.object({sequence:sequenceSchema,preview:z.boolean()})).mutation(({input})=>renderSequence(input.sequence,input.preview)),
  scanGallery: t.procedure.query(({ ctx }) => galleryCatalog(ctx.db.raw)),
  /** A rating (0 clears it), a note and tags for one gallery file, by its path. */
  galleryNote: t.procedure
    .input(z.object({ path: z.string().trim().min(1).max(1000), rating: z.number().int().min(0).max(5).optional(), note: z.string().max(4000).optional(), tags: z.array(z.string().max(40)).max(24).optional() }))
    .mutation(({ ctx, input }) => {
      try {
        return setGalleryNote(ctx.db.raw, input.path, input);
      } catch (err) {
        if (err instanceof GalleryError) throw new TRPCError({ code: 'BAD_REQUEST', message: err.message });
        throw err;
      }
    }),
  worldBible: t.router({
    versions: bibleProcedure.query(({ ctx }) => {
      const world = scopeOf(ctx.db.raw).world;
      return ctx.db.raw.prepare(`SELECT id, revision FROM bible_entries WHERE series_id ${inList(world)} ORDER BY id`).all(...world) as { id: string; revision: number }[];
    }),
    list: bibleProcedure.query(({ ctx }) => listBibleEntries(ctx.db.raw)),
    create: bibleProcedure.input(bibleCreateSchema).mutation(({ ctx, input }) => createBibleEntry(ctx.db.raw, input)),
    update: bibleProcedure.input(bibleUpdateSchema).mutation(({ ctx, input }) => updateBibleEntry(ctx.db.raw, input)),
    remove: bibleProcedure.input(bibleVersionSchema).mutation(({ ctx, input }) => deleteBibleEntry(ctx.db.raw, input)),
  }),
  // The render queue: everything handed to a service that takes a while, from every window and agent
  queue: t.router({
    list: t.procedure
      .input(
        z
          .object({
            seriesOnly: z.boolean().optional(),
            activeOnly: z.boolean().optional(),
            limit: z.number().int().min(1).max(500).optional(),
          })
          .optional()
      )
      .query(({ ctx, input }) => listQueue(ctx.db.raw, input ?? {})),
    version: t.procedure.query(({ ctx }) => ({ version: queueVersion(ctx.db.raw) })),
    get: t.procedure.input(z.object({ jobId: z.string().min(1) })).query(({ ctx, input }) => getJob(ctx.db.raw, input.jobId)),
    clearFinished: t.procedure.mutation(({ ctx }) => clearFinished(ctx.db.raw)),
  }),
  // Scenes and the script: episodes are told in scenes; a scene has its script lines and its shots
  scenes: t.router({
    board: sceneProcedure.query(({ ctx }) => getBoard(ctx.db.raw)),
    // The whole story as a shot list: passes, prompts, pictures and prices. Reads only; nothing is sent
    breakdown: sceneProcedure.query(({ ctx }) => buildShotBreakdown(ctx.db)),
    version: sceneProcedure.query(({ ctx }) => ({ version: scenesVersion(ctx.db.raw) })),
    get: sceneProcedure.input(z.object({ sceneId: z.string().min(1) })).query(({ ctx, input }) => getScene(ctx.db.raw, input.sceneId)),
    create: sceneProcedure
      .input(
        z.object({
          episodeId: z.string().min(1).nullable().optional(),
          title: z.string().min(1).max(200),
          summary: z.string().max(4000).optional(),
          location: z.string().max(200).optional(),
          position: z.number().int().min(0).optional(),
        })
      )
      .mutation(({ ctx, input }) => createScene(ctx.db, input)),
    update: sceneProcedure
      .input(
        z.object({
          sceneId: z.string().min(1),
          title: z.string().min(1).max(200).optional(),
          summary: z.string().max(4000).optional(),
          location: z.string().max(200).optional(),
        })
      )
      .mutation(({ ctx, input }) => {
        const { sceneId, ...patch } = input;
        return updateScene(ctx.db.raw, sceneId, patch);
      }),
    move: sceneProcedure
      .input(z.object({ sceneId: z.string().min(1), episodeId: z.string().min(1).nullable().optional(), position: z.number().int().min(0) }))
      .mutation(({ ctx, input }) => moveScene(ctx.db.raw, input.sceneId, { episodeId: input.episodeId, position: input.position })),
    remove: sceneProcedure.input(z.object({ sceneId: z.string().min(1) })).mutation(({ ctx, input }) => deleteScene(ctx.db.raw, input.sceneId)),
    addLine: sceneProcedure
      .input(lineInputSchema.extend({ sceneId: z.string().min(1), position: z.number().int().min(0).optional() }))
      .mutation(({ ctx, input }) => {
        const { sceneId, ...line } = input;
        return addLine(ctx.db.raw, sceneId, line);
      }),
    updateLine: sceneProcedure
      .input(lineInputSchema.partial().extend({ lineId: z.string().min(1) }))
      .mutation(({ ctx, input }) => {
        const { lineId, ...patch } = input;
        return updateLine(ctx.db.raw, lineId, patch);
      }),
    removeLine: sceneProcedure.input(z.object({ lineId: z.string().min(1) })).mutation(({ ctx, input }) => deleteLine(ctx.db.raw, input.lineId)),
    moveLine: sceneProcedure
      .input(z.object({ lineId: z.string().min(1), position: z.number().int().min(0) }))
      .mutation(({ ctx, input }) => moveLine(ctx.db.raw, input.lineId, input.position)),
    replaceScript: sceneProcedure
      .input(z.object({ sceneId: z.string().min(1), lines: z.array(lineInputSchema.extend({ id: z.string().min(1).optional() })).max(500) }))
      .mutation(({ ctx, input }) => replaceScript(ctx.db.raw, input.sceneId, input.lines)),
    addShot: sceneProcedure
      .input(
        z.object({
          sceneId: z.string().min(1),
          title: z.string().max(200).optional(),
          duration: z.number().min(0.5).max(600).optional(),
          position: z.number().int().min(0).optional(),
        })
      )
      .mutation(({ ctx, input }) => {
        const { sceneId, ...rest } = input;
        return addShotToScene(ctx.db, sceneId, rest);
      }),
    attachShot: sceneProcedure
      .input(z.object({ shotId: z.string().min(1), sceneId: z.string().min(1).nullable(), position: z.number().int().min(0).optional() }))
      .mutation(({ ctx, input }) => attachShot(ctx.db.raw, input.shotId, input.sceneId, input.position)),
    voice: sceneProcedure
      .input(
        z.object({
          sceneId: z.string().min(1),
          lineIds: z.array(z.string().min(1)).max(200).optional(),
          redo: z.boolean().optional(),
          gap: z.number().min(0).max(10).optional(),
        })
      )
      .mutation(({ ctx, input }) => voiceLines(ctx.db, input.sceneId, { lineIds: input.lineIds, redo: input.redo, gap: input.gap })),
    fitShot: sceneProcedure
      .input(z.object({ shotId: z.string().min(1), padding: z.number().min(0).max(10).optional() }))
      .mutation(({ ctx, input }) => fitShotToDialogue(ctx.db, input.shotId, input.padding)),
    placeOfShot: sceneProcedure.input(z.object({ shotId: z.string().min(1) })).query(({ ctx, input }) => placeOfShot(ctx.db.raw, input.shotId)),
    // A line added from the Screening room, spoken at the playhead
    addLineAt: sceneProcedure
      .input(
        z.object({
          shotId: z.string().min(1),
          characterId: z.string().min(1),
          text: z.string().trim().min(1).max(4000),
          direction: z.string().max(400).optional(),
          at: z.number().min(0).max(3600),
        })
      )
      .mutation(({ ctx, input }) => addLineAtTime(ctx.db, input)),
  }),
  // Series: the top-level container that keeps one story's cast, world and shots apart from another's
  series: t.router({
    list: seriesProcedure.query(({ ctx }) => ({
      series: listSeries(ctx.db.raw),
      universes: listUniverses(ctx.db.raw),
      active: getActiveSeries(ctx.db.raw),
    })),
    active: seriesProcedure.query(({ ctx }) => getActiveSeries(ctx.db.raw)),
    create: seriesProcedure.input(z.object({ name: z.string() })).mutation(({ ctx, input }) => ctx.db.createSeries(input.name)),
    rename: seriesProcedure
      .input(z.object({ seriesId: z.string().min(1), name: z.string() }))
      .mutation(({ ctx, input }) => {
        renameSeries(ctx.db.raw, input.seriesId, input.name);
        return { ok: true };
      }),
    setActive: seriesProcedure.input(z.object({ seriesId: z.string().min(1) })).mutation(({ ctx, input }) => {
      setActiveSeries(ctx.db.raw, input.seriesId, 'ui');
      return { ok: true };
    }),
    setUniverse: seriesProcedure
      .input(
        z.object({
          seriesId: z.string().min(1),
          universe: z.union([z.object({ id: z.string().min(1) }), z.object({ name: z.string() }), z.null()]),
        })
      )
      .mutation(({ ctx, input }) => {
        setSeriesUniverse(ctx.db.raw, input.seriesId, input.universe);
        return { ok: true };
      }),
    setSharing: seriesProcedure
      .input(
        z.object({
          seriesId: z.string().min(1),
          cast: z.boolean().optional(),
          world: z.boolean().optional(),
          timeline: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }) => {
        const { seriesId, ...share } = input;
        setSeriesSharing(ctx.db.raw, seriesId, share);
        return { ok: true };
      }),
  }),
  loadStory: t.procedure.query(({ ctx }) => loadStory(ctx.db.raw)),
  saveStory: t.procedure.input(storySchema).mutation(({ ctx, input }) => {
    const revision = saveStory(ctx.db.raw, input);
    if (revision === null) {
      throw new TRPCError({ code: 'CONFLICT', message: 'Another editor saved a newer story.' });
    }
    return { revision };
  }),
  stats: t.procedure.query(({ ctx }) => ctx.db.getStats()),

  listShots: t.procedure.query(({ ctx }) => ({
    shots: ctx.db.listShots(),
    defaultId: defaultShotId(),
  })),

  shotVersion: t.procedure
    .input(z.object({ shotId: z.string().min(1).default(defaultShotId) }))
    .query(({ ctx, input }) => ({
      shotId: input.shotId,
      updatedAt: ctx.db.getShotUpdatedAt(input.shotId),
    })),

  loadShot: t.procedure
    .input(z.object({ shotId: z.string().min(1).default(defaultShotId) }))
    .query(({ ctx, input }) => {
      const shot = ctx.db.loadShot(input.shotId);
      if (!shot) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `Shot "${input.shotId}" not found` });
      }
      return {
        id: input.shotId,
        shot,
        stats: ctx.db.getStats(),
        updatedAt: ctx.db.getShotUpdatedAt(input.shotId),
      };
    }),

  saveShot: t.procedure
    .input(
      z.object({
        shotId: z.string().min(1).default(defaultShotId),
        shot: z.custom<ShotState>((v) => typeof v === 'object' && v !== null),
        /** What this save changed, in the viewer's words; shown in the Studio's recent changes. */
        label: z.string().min(1).max(80).optional(),
      })
    )
    .mutation(({ ctx, input }) => {
      ctx.db.history.withContext({ label: input.label ?? 'Studio edit', source: 'ui' }, () =>
        ctx.db.saveShot(input.shotId, input.shot)
      );
      return {
        ok: true as const,
        stats: ctx.db.getStats(),
        updatedAt: ctx.db.getShotUpdatedAt(input.shotId),
      };
    }),

  patchBone: t.procedure
    .input(
      z.object({
        keyframeId: z.string().min(1),
        boneName: boneNameSchema,
        rx: z.number(),
        ry: z.number(),
        rz: z.number(),
        label: z.string().min(1).max(80).optional(),
      })
    )
    .mutation(({ ctx, input }) => {
      const updatedAt = ctx.db.history.withContext({ label: input.label ?? 'Studio edit', source: 'ui' }, () =>
        ctx.db.updateSingleBone(input.keyframeId, input.boneName as BoneName, input.rx, input.ry, input.rz)
      );
      return { ok: true as const, updatedAt };
    }),

  patchRoot: t.procedure
    .input(
      z.object({
        keyframeId: z.string().min(1),
        rootX: z.number(),
        rootY: z.number(),
        rootZ: z.number(),
        label: z.string().min(1).max(80).optional(),
      })
    )
    .mutation(({ ctx, input }) => {
      const updatedAt = ctx.db.history.withContext({ label: input.label ?? 'Studio edit', source: 'ui' }, () =>
        ctx.db.updateKeyframeRoot(input.keyframeId, input.rootX, input.rootY, input.rootZ)
      );
      return { ok: true as const, updatedAt };
    }),

  // --- Character Profiles (Base) & Reference Sheets (Locking Step) ---
  listCharacterProfiles: t.procedure
    .input(z.object({ shotId: z.string().default(defaultShotId) }).optional())
    .query(({ ctx, input }) => ctx.db.listCharacterProfiles(input?.shotId ?? defaultShotId())),

  saveCharacterProfile: t.procedure
    .input(
      z.object({
        shotId: z.string().default(defaultShotId),
        actorId: z.string().min(1),
        archetype: z.string(),
        personality: z.string(),
        combatStyle: z.string(),
        hairDetails: z.string(),
        outfitDetails: z.string(),
        motifs: z.string(),
        animeStyle: z.string(),
        locked: z.boolean().default(false),
      })
    )
    .mutation(({ ctx, input }) => {
      const rec = { ...input, updatedAt: Date.now() };
      ctx.db.saveCharacterProfile(rec);
      return { ok: true as const, profile: rec };
    }),

  setCharacterLocked: t.procedure
    .input(
      z.object({
        shotId: z.string().default(defaultShotId),
        actorId: z.string().min(1),
        locked: z.boolean(),
      })
    )
    .mutation(({ ctx, input }) => {
      ctx.db.setCharacterLocked(input.shotId, input.actorId, input.locked);
      return { ok: true as const, locked: input.locked };
    }),

  listCharacterSheets: t.procedure
    .input(z.object({ shotId: z.string().optional() }).optional())
    .query(({ ctx, input }) => ctx.db.listCharacterSheets(input?.shotId)),

  buildCharacterPrompt: t.procedure
    .input(
      z.object({
        name: z.string().min(1),
        archetype: z.string().default('anime protagonist'),
        hairDetails: z.string().default(''),
        outfitDetails: z.string().default(''),
        animeStyle: z.string().default('High-end 2D theatrical anime, MAPPA/ufotable style'),
        sheetLayout: z
          .enum(['turnaround_expressions', 'three_view', 'hero_key_art'])
          .default('turnaround_expressions'),
        proportion: z.enum(['shonen', 'seinen', 'shojo', 'chibi', 'child']).default('shonen'),
        hairStyle: z.enum(['spiky', 'long', 'ponytail', 'none']).default('spiky'),
        rightHandProp: z.string().default('katana'),
        leftHandProp: z.string().default('none'),
        showCloak: z.boolean().default(true),
        palette: z.object({
          skin: z.string(),
          hair: z.string(),
          outfitPrimary: z.string(),
          outfitSecondary: z.string(),
          accent: z.string(),
        }),
      })
    )
    .query(({ input }) => ({
      prompt: buildCharacterSheetPrompt({
        ...input,
        rightHandProp: input.rightHandProp as PropId,
        leftHandProp: input.leftHandProp as PropId,
      }),
    })),

  generateCharacterSheet: t.procedure
    .input(
      z.object({
        shotId: z.string().default(defaultShotId),
        actorId: z.string().min(1),
        name: z.string().min(1),
        prompt: z.string().min(10),
        model: z.string().default('gpt-image-2.6-sunburst'),
        size: z.enum(['1536x1024', '1024x1024', '1024x1536']).default('1536x1024'),
        quality: z.enum(['high', 'medium', 'low']).default('high'),
        apiKey: z.string().optional(),
        baseUrl: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const sheet = await generateCharacterSheetViaOpenAI(ctx.db, input);
        ctx.db.recordSheetEvidence(sheet.id, input.actorId);
        ctx.db.setCharacterLocked(input.shotId, input.actorId, true);
        ctx.db.setRosterSheetAndLock(input.actorId, sheet.imageUrl);
        return { ok: true as const, sheet, stats: ctx.db.getStats() };
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }),

  importCharacterSheet: t.procedure
    .input(
      z.object({
        shotId: z.string().default(defaultShotId),
        actorId: z.string().min(1),
        name: z.string().min(1),
        prompt: z.string().default('Imported from local ChatGPT Desktop App'),
        model: z.string().default('gpt-image-2.6 (ChatGPT Desktop)'),
        dataUrl: z.string().min(32),
      })
    )
    .mutation(({ ctx, input }) => {
      const match = input.dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
      if (!match) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid image data URL.' });
      }
      const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : (match[1].toLowerCase() as 'png' | 'webp' | 'jpg');
      const buffer = Buffer.from(match[2], 'base64');
      const sheet = saveSheetImageBuffer(ctx.db, {
        shotId: input.shotId,
        actorId: input.actorId,
        name: input.name,
        prompt: input.prompt,
        model: input.model,
        source: 'chatgpt-desktop',
        buffer,
        ext,
      });
      ctx.db.recordSheetEvidence(sheet.id, input.actorId);
      ctx.db.setCharacterLocked(input.shotId, input.actorId, true);
      ctx.db.setRosterSheetAndLock(input.actorId, sheet.imageUrl);
      return { ok: true as const, sheet, stats: ctx.db.getStats() };
    }),

  // --- Unlimited Character Roster Page CRUD ---
  listRosterCharacters: t.procedure.query(({ ctx }) => ctx.db.listRosterCharacters()),

  upsertRosterCharacter: t.procedure
    .input(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        archetype: z.string(),
        personality: z.string(),
        combatStyle: z.string(),
        hairDetails: z.string(),
        outfitDetails: z.string(),
        motifs: z.string(),
        animeStyle: z.string(),
        proportion: z.enum(['shonen', 'seinen', 'shojo', 'chibi', 'child']),
        hairStyle: z.enum(['spiky', 'long', 'ponytail', 'none']),
        rightHandProp: z.string(),
        leftHandProp: z.string(),
        showCloak: z.boolean(),
        skinHex: z.string(),
        hairHex: z.string(),
        outfitPrimaryHex: z.string(),
        outfitSecondaryHex: z.string(),
        accentHex: z.string(),
        locked: z.boolean(),
        sheetUrl: z.string().nullable().optional(),
      })
    )
    .mutation(({ ctx, input }) => {
      const rec = {
        ...input,
        rightHandProp: input.rightHandProp as PropId,
        leftHandProp: input.leftHandProp as PropId,
        sheetUrl: input.sheetUrl ?? null,
        updatedAt: Date.now(),
      };
      ctx.db.upsertRosterCharacter(rec);
      return { ok: true as const, character: rec };
    }),

  /** Where the face is on the character's sheet, so a portrait can be cut from it. */
  setCharacterPortraitCrop: t.procedure
    .input(
      z.object({
        characterId: z.string().min(1),
        crop: z
          .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), size: z.number().min(0.02).max(1) })
          .nullable(),
      })
    )
    .mutation(({ ctx, input }) => {
      ctx.db.setRosterPortraitCrop(input.characterId, input.crop);
      return { ok: true as const };
    }),

  deleteRosterCharacter: t.procedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(({ ctx, input }) => {
      ctx.db.deleteRosterCharacter(input.id);
      return { ok: true as const };
    }),

  addRosterCharacterToShot: t.procedure
    .input(
      z.object({
        characterId: z.string().min(1),
        shotId: z.string().default(defaultShotId),
      })
    )
    .mutation(({ ctx, input }) => {
      const roster = ctx.db.listRosterCharacters();
      const ch = roster.find((r) => r.id === input.characterId);
      if (!ch) throw new TRPCError({ code: 'NOT_FOUND', message: 'Roster character not found' });
      const shot = ctx.db.loadShot(input.shotId);
      if (!shot) throw new TRPCError({ code: 'NOT_FOUND', message: 'Shot not found' });

      const existing = shot.actors.find((a) => a.character.id === ch.id);
      if (existing) {
        existing.character = {
          ...existing.character,
          name: ch.name,
          proportion: ch.proportion,
          hairStyle: ch.hairStyle,
          rightHandProp: ch.rightHandProp,
          leftHandProp: ch.leftHandProp,
          showKatana: ch.rightHandProp !== 'none' || ch.leftHandProp !== 'none',
          showCloak: ch.showCloak,
          palette: {
            skin: ch.skinHex,
            hair: ch.hairHex,
            outfitPrimary: ch.outfitPrimaryHex,
            outfitSecondary: ch.outfitSecondaryHex,
            accent: ch.accentHex,
          },
        };
      } else {
        const pose = getPresetPose('ready_stance');
        const offsetX = (shot.actors.length % 2 === 0 ? -1 : 1) * (1.2 + Math.floor(shot.actors.length / 2) * 0.8);
        pose.rootPos = [offsetX, pose.rootPos[1], 0];
        shot.actors.push({
          character: {
            id: ch.id,
            name: ch.name,
            proportion: ch.proportion,
            hairStyle: ch.hairStyle,
            rightHandProp: ch.rightHandProp,
            leftHandProp: ch.leftHandProp,
            showKatana: ch.rightHandProp !== 'none' || ch.leftHandProp !== 'none',
            showCloak: ch.showCloak,
            semanticOffset: shot.actors.length,
            palette: {
              skin: ch.skinHex,
              hair: ch.hairHex,
              outfitPrimary: ch.outfitPrimaryHex,
              outfitSecondary: ch.outfitSecondaryHex,
              accent: ch.accentHex,
            },
          },
          keyframes: [
            { id: `${ch.id}-kf-1`, time: 0, label: 'Entrance Stance', easing: 'hold', pose },
          ],
        });
      }
      ctx.db.saveShot(input.shotId, shot);
      ctx.db.saveCharacterProfile({
        shotId: input.shotId,
        actorId: ch.id,
        archetype: ch.archetype,
        personality: ch.personality,
        combatStyle: ch.combatStyle,
        hairDetails: ch.hairDetails,
        outfitDetails: ch.outfitDetails,
        motifs: ch.motifs,
        animeStyle: ch.animeStyle,
        locked: ch.locked,
        updatedAt: Date.now(),
      });
      return { ok: true as const, actorCount: shot.actors.length };
    }),

  launchChatGPTDesktop: t.procedure.mutation(async () => launchLocalChatGPTDesktop()),

  deleteCharacterSheet: t.procedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(({ ctx, input }) => {
      ctx.db.deleteCharacterSheet(input.id);
      return { ok: true as const, stats: ctx.db.getStats() };
    }),

  // --- Pre-Sheet Concept Views & Approved Reference Checkmarks ---
  listCharacterConcepts: t.procedure
    .input(z.object({ characterId: z.string().min(1) }))
    .query(({ ctx, input }) => ctx.db.listCharacterConcepts(input.characterId)),

  buildConceptViewPrompt: t.procedure
    .input(
      z.object({
        viewSlot: z.enum(['main_portrait', 'front_full', 'action_pose', 'side_back', 'expressions']),
        name: z.string().min(1),
        archetype: z.string().default('anime character'),
        hairDetails: z.string().default(''),
        outfitDetails: z.string().default(''),
        animeStyle: z.string().default('High-end 2D theatrical anime, MAPPA/ufotable style'),
        proportion: z.enum(['shonen', 'seinen', 'shojo', 'chibi', 'child']).default('shonen'),
        hairStyle: z.enum(['spiky', 'long', 'ponytail', 'none']).default('spiky'),
        rightHandProp: z.string().default('katana'),
        leftHandProp: z.string().default('none'),
        showCloak: z.boolean().default(true),
        palette: z.object({
          skin: z.string(),
          hair: z.string(),
          outfitPrimary: z.string(),
          outfitSecondary: z.string(),
          accent: z.string(),
        }),
      })
    )
    .query(({ input }) => ({
      prompt: buildConceptViewPrompt(
        {
          ...input,
          sheetLayout: 'turnaround_expressions',
          rightHandProp: input.rightHandProp as PropId,
          leftHandProp: input.leftHandProp as PropId,
        },
        input.viewSlot as ConceptViewSlot
      ),
    })),

  generateConceptView: t.procedure
    .input(
      z.object({
        characterId: z.string().min(1),
        viewSlot: z.enum(['main_portrait', 'front_full', 'action_pose', 'side_back', 'expressions']),
        prompt: z.string().min(10),
        model: z.string().default('gpt-image-2.6-sunburst'),
        size: z.enum(['1536x1024', '1024x1024', '1024x1536']).default('1024x1024'),
        quality: z.enum(['high', 'medium', 'low']).default('high'),
        apiKey: z.string().optional(),
        baseUrl: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const concept = await generateConceptViewViaOpenAI(ctx.db, {
          ...input,
          viewSlot: input.viewSlot as ConceptViewSlot,
        });
        return { ok: true as const, concept };
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }),

  importConceptView: t.procedure
    .input(
      z.object({
        characterId: z.string().min(1),
        viewSlot: z.enum(['main_portrait', 'front_full', 'action_pose', 'side_back', 'expressions']),
        prompt: z.string().default(''),
        dataUrl: z.string().min(32),
      })
    )
    .mutation(({ ctx, input }) => {
      const match = input.dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
      if (!match) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid image data URL.' });
      }
      const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : (match[1].toLowerCase() as 'png' | 'webp' | 'jpg');
      const buffer = Buffer.from(match[2], 'base64');
      const concept = saveConceptImageBuffer(ctx.db, {
        characterId: input.characterId,
        viewSlot: input.viewSlot as ConceptViewSlot,
        prompt: input.prompt,
        buffer,
        ext,
      });
      return { ok: true as const, concept };
    }),

  toggleConceptApproved: t.procedure
    .input(z.object({ id: z.string().min(1), approved: z.boolean() }))
    .mutation(({ ctx, input }) => {
      ctx.db.toggleConceptApproved(input.id, input.approved);
      return { ok: true as const };
    }),

  deleteConceptView: t.procedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(({ ctx, input }) => {
      ctx.db.deleteCharacterConcept(input.id);
      return { ok: true as const };
    }),

  getCharacterEvidenceTrail: t.procedure
    .input(z.object({ characterId: z.string().min(1) }))
    .query(({ ctx, input }) => ctx.db.getCharacterEvidenceTrail(input.characterId)),

  // Edit history for the Studio's activity list and undo / redo buttons
  shotHistory: t.procedure
    .input(z.object({ shotId: z.string().min(1).default(defaultShotId), limit: z.number().int().min(1).max(100).default(25) }))
    .query(({ ctx, input }) => ctx.db.history.list(input.shotId, input.limit)),

  undoShot: t.procedure
    .input(z.object({ shotId: z.string().min(1).default(defaultShotId) }))
    .mutation(({ ctx, input }) => ({
      ...ctx.db.history.undo(input.shotId, 1),
      updatedAt: ctx.db.getShotUpdatedAt(input.shotId),
    })),

  redoShot: t.procedure
    .input(z.object({ shotId: z.string().min(1).default(defaultShotId) }))
    .mutation(({ ctx, input }) => ({
      ...ctx.db.history.redo(input.shotId, 1),
      updatedAt: ctx.db.getShotUpdatedAt(input.shotId),
    })),

  restoreShotRevision: t.procedure
    .input(z.object({ shotId: z.string().min(1).default(defaultShotId), seq: z.number().int().min(1) }))
    .mutation(({ ctx, input }) => ({
      ...ctx.db.history.withContext({ label: 'Restore from Studio', source: 'ui' }, () => ctx.db.history.restore(input.shotId, input.seq)),
      updatedAt: ctx.db.getShotUpdatedAt(input.shotId),
    })),

  // --- Settings: where the ElevenLabs key comes from, and the defaults for speech and sound ---
  // No procedure returns the key, and none takes it in a query. A typed key arrives once, in the POST body
  // of replaceVoiceServiceKey, and goes into the settings file beside the database (never into the database).
  voiceServiceStatus: t.procedure.query(() => getVoiceServiceStatus()),

  studioSettings: t.procedure.query(() => ({ defaults: getDefaults(), status: getVoiceServiceStatus() })),

  // Each value was checked against its list above; cleanDefaults checks again as it saves
  saveStudioDefaults: t.procedure.input(studioDefaultsPatch).mutation(({ input }) => ({ defaults: saveDefaults(input as Partial<StudioDefaults>) })),

  restoreStudioDefaults: t.procedure.mutation(() => ({ defaults: restoreDefaults() })),

  /** Read-only: asks ElevenLabs whether it accepts the key, and reads the plan and usage. */
  checkVoiceService: t.procedure.mutation(async () => {
    const status = await checkVoiceService();
    if (!status.connected || status.lastCall === 'rejected') return { status, account: null, accountProblem: null };
    try {
      return { status, account: await getVoiceAccount(), accountProblem: null };
    } catch (err) {
      return { status, account: null, accountProblem: err instanceof Error ? err.message : 'The plan and usage could not be read.' };
    }
  }),

  /** Keeps a typed key once ElevenLabs has accepted it. A key that is refused is not kept. */
  replaceVoiceServiceKey: t.procedure
    .input(z.object({ apiKey: z.string().trim().min(1).max(400) }))
    .mutation(({ input }) =>
      voiceCall(async () => {
        await checkKey(input.apiKey);
        setTypedKey(input.apiKey);
        return { status: await checkVoiceService() };
      })
    ),

  forgetVoiceServiceKey: t.procedure.mutation(() => {
    forgetTypedKey();
    return { status: getVoiceServiceStatus() };
  }),

  /** Points the studio at a keys file. Only the one named line is read, each time the key is needed. */
  useVoiceKeyFile: t.procedure
    .input(z.object({ path: z.string().trim().min(1).max(1000), variable: z.string().trim().min(1).max(100) }))
    .mutation(({ input }) =>
      voiceCall(async () => {
        setKeyFile(input);
        return { status: getVoiceServiceStatus() };
      })
    ),

  stopUsingVoiceKeyFile: t.procedure.mutation(() => {
    stopUsingKeyFile();
    return { status: getVoiceServiceStatus() };
  }),

  // --- Settings: the OpenAI key (character art) and the fal.ai key (video), the same way as ElevenLabs.
  // No procedure returns a key; a typed one arrives once, in the POST body of replaceKey.
  serviceKeys: t.router({
    status: t.procedure.input(z.object({ service: keyedServiceSchema })).query(({ input }) => getServiceKeyStatus(input.service)),
    /** Read-only: OpenAI lists the models the key can use. fal.ai is not asked. */
    check: t.procedure.input(z.object({ service: keyedServiceSchema })).mutation(({ input }) => keyCall(() => checkServiceKey(input.service))),
    replaceKey: t.procedure
      .input(z.object({ service: keyedServiceSchema, apiKey: z.string().trim().min(1).max(400) }))
      .mutation(({ input }) => keyCall(() => replaceServiceKey(input.service, input.apiKey))),
    forgetKey: t.procedure.input(z.object({ service: keyedServiceSchema })).mutation(({ input }) => forgetServiceKey(input.service)),
    useKeyFile: t.procedure
      .input(z.object({ service: keyedServiceSchema, path: z.string().trim().min(1).max(1000), variable: z.string().trim().min(1).max(100) }))
      .mutation(({ input }) => keyCall(() => useServiceKeyFile(input.service, { path: input.path, variable: input.variable }))),
    stopKeyFile: t.procedure.input(z.object({ service: keyedServiceSchema })).mutation(({ input }) => stopServiceKeyFile(input.service)),
  }),

  // --- Voices (ElevenLabs and the voices built into this computer), and the sound placed in a shot ---

  listVoiceCatalog: t.procedure.query(() => listVoiceCatalog()),

  listCharacterVoices: t.procedure.query(({ ctx }) => ctx.db.listCharacterVoices()),

  assignCharacterVoice: t.procedure
    .input(assignVoiceSchema)
    .mutation(({ ctx, input }) => {
      const rec = voiceRecord(input);
      ctx.db.upsertCharacterVoice(rec);
      return { ok: true as const, voice: rec };
    }),

  removeCharacterVoice: t.procedure
    .input(z.object({ characterId: z.string().min(1) }))
    .mutation(({ ctx, input }) => {
      ctx.db.deleteCharacterVoice(input.characterId);
      return { ok: true as const };
    }),

  /** Speaks one line with a voice and returns the audio. Nothing is saved or placed in a shot. */
  testVoiceLine: t.procedure
    .input(
      z.object({
        provider: audioProviderSchema,
        voiceId: z.string().min(1),
        text: z.string().trim().min(1).max(600),
        modelId: z.string().optional(),
        stability: z.number().min(0).max(1).optional(),
        similarityBoost: z.number().min(0).max(1).optional(),
        style: z.number().min(0).max(1).optional(),
        speed: z.number().min(0.5).max(2.0).optional(),
        localBaseUrl: z.string().optional(),
        referenceAudioPath: z.string().nullable().optional(),
        referenceText: z.string().nullable().optional(),
      })
    )
    .mutation(({ input }) =>
      voiceCall(async () => {
        const audio = await synthesizeSpeech(input);
        return { mediaType: audio.mediaType, audioBase64: audio.buffer.toString('base64') };
      })
    ),

  /** Audition a local Fish Audio Drama 3 voice with a seed + sample line before locking it as an anchor. */
  auditionDrama3Voice: t.procedure
    .input(
      z.object({
        text: z.string().trim().min(1).max(600),
        seed: z.number().int().min(0).max(2147483647).optional(),
        temperature: z.number().min(0).max(2).optional(),
        characterId: z.string().min(1).optional(),
      })
    )
    .mutation(({ input }) =>
      voiceCall(async () => {
        const { buffer, seed } = await synthesizeWithDrama3({
          text: input.text,
          seed: input.seed ?? Math.floor(Math.random() * 900000) + 1000,
          temperature: input.temperature ?? 0.9,
          speaker: input.characterId,
        });
        return {
          seed,
          text: input.text,
          mediaType: 'audio/wav',
          audioBase64: buffer.toString('base64'),
        };
      })
    ),

  /** Lock an auditioned, uploaded, or existing clip as a character's permanent Fish Drama 3 voice anchor. */
  lockDrama3VoiceAnchor: t.procedure
    .input(
      z.object({
        characterId: z.string().min(1),
        voiceName: z.string().trim().min(1).max(100),
        referenceText: z.string().trim().max(1000).default(''),
        audioDataUrl: z.string().min(32).optional(),
        audioTrackId: z.string().min(1).optional(),
        sourcePath: z.string().min(1).optional(),
        seed: z.number().int().optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      voiceCall(async () => {
        const res = await lockDrama3VoiceAnchor(ctx.db, input);
        return { ok: true as const, ...res };
      })
    ),

  /** Unlock/clear a character's Fish Drama 3 reference audio anchor so they can be recast. */
  clearDrama3VoiceAnchor: t.procedure
    .input(z.object({ characterId: z.string().min(1) }))
    .mutation(({ ctx, input }) => {
      const existing = ctx.db.listCharacterVoices().find((v) => v.characterId === input.characterId);
      if (existing) {
        ctx.db.upsertCharacterVoice({
          ...existing,
          referenceAudioPath: null,
          referenceText: null,
          updatedAt: Date.now(),
        });
      }
      return { ok: true as const, characterId: input.characterId };
    }),

  designVoicePreviews: t.procedure
    .input(z.object({ description: z.string().trim().min(20).max(1000), sampleText: z.string().optional() }))
    .mutation(({ input }) => voiceCall(() => designVoicePreviews(input))),

  /** Saves a designed preview to the ElevenLabs account, and gives it to a cast member when one is named. */
  saveDesignedVoice: t.procedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(100),
        description: z.string().trim().min(20).max(1000),
        generatedVoiceId: z.string().min(1),
        playedNotSelected: z.array(z.string()).optional(),
        characterId: z.string().min(1).optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      voiceCall(async () => {
        const voice = await saveDesignedVoice(input);
        if (input.characterId) assignNewVoice(ctx.db, input.characterId, voice.voiceId, voice.name);
        return { ok: true as const, voice };
      })
    ),

  /** Instant voice clone from uploaded recordings. Refused unless the person confirms the right to use the voice. */
  cloneVoice: t.procedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(100),
        consent: z.literal(true),
        samples: z
          .array(z.object({ fileName: z.string().min(1).max(200), dataUrl: z.string().min(32) }))
          .min(1)
          .max(10),
        characterId: z.string().min(1).optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      voiceCall(async () => {
        const samples = input.samples.map((s) => {
          const match = /^data:(audio\/[a-z0-9.+-]+)(?:;[^,]*)?;base64,(.+)$/i.exec(s.dataUrl);
          if (!match) throw new Error(`“${s.fileName}” is not an audio file. Use MP3, WAV, M4A or OGG recordings.`);
          return { fileName: s.fileName, mediaType: match[1].toLowerCase(), buffer: Buffer.from(match[2], 'base64') };
        });
        const voice = await cloneVoiceFromSamples({ name: input.name, samples });
        if (input.characterId) assignNewVoice(ctx.db, input.characterId, voice.voiceId, voice.name);
        return { ok: true as const, voice };
      })
    ),

  /** Deletes a voice from the ElevenLabs account, and from any cast member who was using it. */
  deleteAccountVoice: t.procedure
    .input(z.object({ voiceId: z.string().min(1) }))
    .mutation(({ ctx, input }) => voiceCall(async () => ({ ok: true as const, ...(await deleteAccountVoice(ctx.db, input.voiceId)) }))),

  listAudioTracks: t.procedure
    .input(z.object({ shotId: z.string().default(defaultShotId) }).optional())
    .query(({ ctx, input }) => ctx.db.listAudioTracks(input?.shotId ?? defaultShotId())),

  generateVoiceLine: t.procedure
    .input(
      z.object({
        shotId: z.string().default(defaultShotId),
        characterId: z.string().min(1),
        text: z.string().min(1),
        label: z.string().optional(),
        startTime: z.number().min(0).default(0),
        volume: z.number().min(0).max(1.5).default(1.0),
        provider: audioProviderSchema.optional(),
        voiceId: z.string().optional(),
        modelId: z.string().optional(),
        stability: z.number().min(0).max(1).optional(),
        similarityBoost: z.number().min(0).max(1).optional(),
        style: z.number().min(0).max(1).optional(),
        speed: z.number().min(0.5).max(2.0).optional(),
        localBaseUrl: z.string().optional(),
      })
    )
    .mutation(({ ctx, input }) => voiceCall(async () => ({ ok: true as const, track: await generateVoiceLine(ctx.db, input) }))),

  generateSfxOrMusic: t.procedure
    .input(
      z.object({
        shotId: z.string().default(defaultShotId),
        kind: z.enum(['sfx', 'music']),
        prompt: z.string().min(3),
        label: z.string().optional(),
        startTime: z.number().min(0).default(0),
        durationSec: z.number().min(0.5).max(60).optional(),
        provider: z.enum(['stable-audio-3', 'elevenlabs']).optional(),
        negativePrompt: z.string().optional(),
        steps: z.number().int().min(4).max(50).optional(),
        cfgScale: z.number().min(0).max(15).optional(),
        seed: z.number().int().optional(),
        promptInfluence: z.number().min(0).max(1).optional(),
        volume: z.number().min(0).max(1.5).optional(),
      })
    )
    .mutation(({ ctx, input }) => voiceCall(async () => ({ ok: true as const, track: await generateSoundEffectOrMusic(ctx.db, input) }))),

  importAudioTrack: t.procedure
    .input(
      z.object({
        shotId: z.string().default(defaultShotId),
        kind: z.enum(['dialogue', 'sfx', 'music']),
        characterId: z.string().nullable().default(null),
        label: z.string().min(1),
        startTime: z.number().min(0).default(0),
        durationSec: z.number().min(0.5).default(10),
        volume: z.number().min(0).max(1.5).default(0.8),
        dataUrl: z.string().min(32),
      })
    )
    .mutation(({ ctx, input }) => {
      const match = input.dataUrl.match(/^data:audio\/(mpeg|mp3|wav|wave|x-wav|ogg);base64,(.+)$/i);
      if (!match) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'That file cannot be used. Choose an MP3, WAV or OGG file.' });
      }
      const rawType = match[1].toLowerCase();
      const ext: 'mp3' | 'wav' | 'ogg' = rawType.includes('wav') ? 'wav' : rawType === 'ogg' ? 'ogg' : 'mp3';
      const buffer = Buffer.from(match[2], 'base64');
      const track = saveAudioBuffer(ctx.db, {
        shotId: input.shotId,
        kind: input.kind,
        characterId: input.characterId,
        label: input.label,
        textOrPrompt: input.label,
        provider: 'local-upload',
        voiceId: null,
        startTime: input.startTime,
        durationSec: input.durationSec,
        volume: input.volume,
        buffer,
        ext,
      });
      return { ok: true as const, track };
    }),

  /** Moves a sound, changes its volume or name, or records its real length. */
  updateAudioTrack: t.procedure
    .input(
      z.object({
        id: z.string().min(1),
        startTime: z.number().min(0).max(3600).optional(),
        volume: z.number().min(0).max(1.5).optional(),
        label: z.string().min(1).max(200).optional(),
        durationSec: z.number().positive().max(3600).optional(),
      })
    )
    .mutation(({ ctx, input }) => {
      const { id, ...patch } = input;
      try {
        return { ok: true as const, track: updateAudioTrack(ctx.db, id, patch) };
      } catch (err) {
        if (err instanceof AudioTrackError) throw new TRPCError({ code: 'BAD_REQUEST', message: err.message });
        throw err;
      }
    }),

  deleteAudioTrack: t.procedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(({ ctx, input }) => {
      deleteAudioTrack(ctx.db, input.id);
      return { ok: true as const };
    }),

  // --- Screening MP4 Export & Anime Video Generation (MiniMax H3 Ref2VA / Seedance) ---
  localH3Status: t.procedure.query(() => getLocalH3Status()),

  listShotReferenceImages: t.procedure
    .input(z.object({ shotId: z.string().optional(), segmentStart: z.number().min(0).optional(), segmentEnd: z.number().min(0).optional() }).optional())
    .query(({ ctx, input }) =>
      resolveShotReferenceImages(
        ctx.db,
        input?.shotId ?? defaultShotId(),
        input?.segmentStart !== undefined && input?.segmentEnd !== undefined ? { start: input.segmentStart, end: input.segmentEnd } : undefined
      )
    ),

  // One background reference per camera angle (see server/backgroundPlates.ts)
  saveBackgroundPlates: t.procedure
    .input(
      z.object({
        shotId: z.string().default(defaultShotId),
        plates: z
          .array(
            z.object({
              cutId: z.string().min(1),
              startTime: z.number(),
              endTime: z.number(),
              presetId: z.string().min(1),
              targetActorId: z.string(),
              actLabel: z.string(),
              frameTime: z.number(),
              dataUrl: z.string().min(32),
            })
          )
          .min(1)
          .max(80),
      })
    )
    .mutation(({ ctx, input }) => ({
      ok: true as const,
      plates: saveBackgroundPlates(ctx.db, input.shotId, input.plates.map((p) => ({ ...p, presetId: p.presetId as CameraPresetId }))),
    })),

  listBackgroundPlates: t.procedure
    .input(z.object({ shotId: z.string().optional() }).optional())
    .query(({ ctx, input }) => listBackgroundPlates(ctx.db, input?.shotId ?? defaultShotId())),

  listVideoRenders: t.procedure
    .input(z.object({ shotId: z.string().optional() }).optional())
    .query(({ ctx, input }) => ctx.db.listVideoRenders(input?.shotId ?? defaultShotId())),

  videoCostSummary: t.procedure
    .input(z.object({ shotId: z.string().optional(), allShots: z.boolean().optional() }).optional())
    .query(({ ctx, input }) => ctx.db.getVideoCostSummary(input?.allShots ? undefined : (input?.shotId ?? defaultShotId()))),

  syncVideoRender: t.procedure
    .input(z.object({ shotId: z.string().optional(), renderId: z.string().min(1), falKey: z.string().optional() }))
    .mutation(async ({ ctx, input }) =>
      syncVideoRender(ctx.db, {
        shotId: input.shotId ?? defaultShotId(),
        renderId: input.renderId,
        falKey: input.falKey,
      })
    ),

  promoteVideoDraft: t.procedure
    .input(
      z.object({
        shotId: z.string().default(defaultShotId),
        renderId: z.string().min(1),
        draftId: z.string().min(1).optional(),
        falKey: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const render = await promoteVideoDraft(ctx.db, {
          shotId: input.shotId,
          renderId: input.renderId,
          draftId: input.draftId,
          falKey: input.falKey,
        });
        return { ok: true as const, render };
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }),

  exportScreeningMp4: t.procedure
    .input(
      z.object({
        shotId: z.string().default(defaultShotId),
        passName: z.enum(['guide', 'flat', 'depth', 'mask']).default('guide'),
        fps: z.number().min(6).max(60).default(15),
        frames: z.array(z.string().min(32)).min(1).max(600),
        includeDryDialogue: z.boolean().default(false),
        /** Where in the shot the frames start, so each line lands at its own time. */
        segmentStart: z.number().min(0).default(0),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Every line spoken while these frames play, each placed where it falls in the part
      const partEnd = input.segmentStart + input.frames.length / input.fps;
      const dryAudio = input.includeDryDialogue
        ? ctx.db
            .listAudioTracks(input.shotId)
            .filter((tr) => tr.kind === 'dialogue' && tr.filePath && tr.durationSec > 0)
            .filter((tr) => tr.startTime < partEnd && tr.startTime + tr.durationSec > input.segmentStart)
            .map((tr) => ({ path: tr.filePath, offsetSec: tr.startTime - input.segmentStart, volume: tr.volume ?? 1 }))
        : [];
      const bundle = await encodeScreeningFramesToMp4({
        shotId: input.shotId,
        passName: input.passName,
        fps: input.fps,
        frames: input.frames,
        dryAudio,
      });
      return { ok: true as const, bundle };
    }),

  generateAnimeVideo: t.procedure
    .input(
      z.object({
        shotId: z.string().default(defaultShotId),
        backend: z.enum([
          'minimax-h3-local',
          'seedance-2.0',
          'seedance-2.0-fast',
          'seedance-2.5-us',
          'seedance-2.5-flash',
          'kling-4.5-i2v',
          'kling-4.5-t2v',
          'kling-4.0-r2v',
          'kling-4.0-flash-r2v',
        ]),
        prompt: z.string().min(1),
        guidePath: z.string().min(1).optional(),
        guideUrl: z.string().min(1).optional(),
        startImagePath: z.string().min(1).optional(),
        endImagePath: z.string().min(1).optional(),
        aspectRatio: z.string().default('16:9'),
        durationSec: z.number().min(1).max(60).default(10),
        resolution: z.enum(['480p', '720p', '1080p']).default('480p'),
        generateAudio: z.boolean().optional(),
        videoFrames: z.number().min(22).max(362).optional(),
        steps: z.number().min(4).max(30).optional(),
        extraRefImages: z
          .array(
            z.object({
              name: z.string().min(1),
              dataUrl: z.string().min(32),
            })
          )
          .max(10)
          .optional(),
        falKey: z.string().optional(),
        comfyUrl: z.string().optional(),
        segmentStart: z.number().min(0).optional(),
        segmentEnd: z.number().min(0).optional(),
        /** The depth and matte passes rendered for the same part, sent with the guide. */
        depthPath: z.string().optional(),
        maskPath: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // The extra passes must be this shot's own exports
      const shotDir = path.resolve(getExportsDir(input.shotId));
      for (const p of [input.depthPath, input.maskPath]) {
        if (p && !path.resolve(p).startsWith(shotDir + path.sep)) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'The depth and matte passes must be exports of this shot.' });
        }
      }
      try {
        const render = await generateAnimeVideo(ctx.db, {
          ...input,
          backend: input.backend as VideoBackendId,
        });
        return { ok: true as const, render };
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }),

  cleanAudioAsset: t.procedure
    .input(cleanAudioAssetInput)
    .mutation(async ({ input }) => cleanAudioAsset(input)),

  layerSfxDesign: t.procedure
    .input(layerSfxDesignInput)
    .mutation(async ({ ctx, input }) => layerSfxDesign(ctx.db.raw, input)),

  masterAudioStereoOrSurround: t.procedure
    .input(masterAudioStereoOrSurroundInput)
    .mutation(async ({ ctx, input }) => masterAudioStereoOrSurround(ctx.db.raw, input)),
});

export type AppRouter = typeof appRouter;
