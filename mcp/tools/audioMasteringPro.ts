import {
  cleanAudioAsset,
  cleanAudioAssetInput,
  layerSfxDesign,
  layerSfxDesignInput,
  masterAudioStereoOrSurround,
  masterAudioStereoOrSurroundInput,
} from '../../server/audioMasteringPro';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

export const audioMasteringProModule: McpToolModule = {
  name: 'audio-mastering-and-sfx',
  description:
    'Broadcast audio restoration & noise reduction (FFT/NLMeans denoise, adeclip, adeclick, de-esser), multi-stem SFX layering & sub-bass impact synthesis, and Stereo (2.0) / Theatrical 5.1 Surround (FL/FR/FC/LFE/BL/BR) mastering.',
  register(server, ctx) {
    server.registerTool(
      'clean_audio_asset',
      {
        title: 'Clean & Denoise Audio Asset (FFT/NLMeans + Declip/Declick)',
        description:
          'Restore noisy, hiss-heavy, or clipped voice/foley stems at 48 kHz float precision using adeclip, adeclick, FFT spectral (afftdn) or NLMeans (anlmdn) noise reduction, rumble HPF, de-esser, vocal presence EQ, and optional EBU R128 loudness normalization. Reports exact before/after LUFS & dBTP.',
        inputSchema: {
          path: cleanAudioAssetInput.shape.path,
          denoiseMode: cleanAudioAssetInput.shape.denoiseMode,
          denoiseStrengthDb: cleanAudioAssetInput.shape.denoiseStrengthDb,
          noiseFloorDb: cleanAudioAssetInput.shape.noiseFloorDb,
          declip: cleanAudioAssetInput.shape.declip,
          declick: cleanAudioAssetInput.shape.declick,
          highpassHz: cleanAudioAssetInput.shape.highpassHz,
          deesser: cleanAudioAssetInput.shape.deesser,
          dialoguePresenceDb: cleanAudioAssetInput.shape.dialoguePresenceDb,
          normalizeTargetLufs: cleanAudioAssetInput.shape.normalizeTargetLufs,
          ceilingDbtp: cleanAudioAssetInput.shape.ceilingDbtp,
          outputName: cleanAudioAssetInput.shape.outputName,
        },
      },
      async (args) => {
        try {
          return jsonResult(await cleanAudioAsset(args));
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'layer_sfx_design',
      {
        title: 'Design Layered Cinema SFX & Sub-Bass Impact',
        description:
          'Stack 1 to 8 studio SFX stems with 0.1 ms offset precision, per-layer gain, pan, pitch shift (semitones), EQ, space reverb, and an optional synthesized theatrical sub-bass drop (45–80 Hz). Outputs a 48 kHz float composite WAV peak-limited at 192 kHz and can place it directly onto the sequence timeline.',
        inputSchema: {
          name: layerSfxDesignInput.shape.name,
          layers: layerSfxDesignInput.shape.layers,
          subDrop: layerSfxDesignInput.shape.subDrop,
          stereoWidth: layerSfxDesignInput.shape.stereoWidth,
          ceilingDbtp: layerSfxDesignInput.shape.ceilingDbtp,
          placeInSequence: layerSfxDesignInput.shape.placeInSequence,
        },
      },
      async (args) => {
        try {
          return jsonResult(await layerSfxDesign(ctx.db.raw, args));
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'master_audio_stereo_or_surround',
      {
        title: 'Master Audio in Stereo (2.0) or Theatrical 5.1 Surround',
        description:
          'Master either a saved sequence (cutId — using true discrete 4-bus 5.1 spatial routing: dialogue in Center FC, music wide across L/R/Surrounds, SFX enveloping + <95 Hz LFE!) OR any existing WAV/MP4 file (path — applying M/S stereo width, glue compression, 5.1 surround upmix, EBU R128 loudness, 192 kHz oversampled limiter, and lossless -c:v copy video re-muxing preserving chapters & soft subtitles). Supports AAC, Dolby AC-3 / E-AC-3, or 48 kHz float WAV.',
        inputSchema: {
          path: masterAudioStereoOrSurroundInput.shape.path,
          cutId: masterAudioStereoOrSurroundInput.shape.cutId,
          layout: masterAudioStereoOrSurroundInput.shape.layout,
          targetLufs: masterAudioStereoOrSurroundInput.shape.targetLufs,
          ceilingDbtp: masterAudioStereoOrSurroundInput.shape.ceilingDbtp,
          stereoWidth: masterAudioStereoOrSurroundInput.shape.stereoWidth,
          denoiseStrengthDb: masterAudioStereoOrSurroundInput.shape.denoiseStrengthDb,
          glueCompression: masterAudioStereoOrSurroundInput.shape.glueCompression,
          audioCodec: masterAudioStereoOrSurroundInput.shape.audioCodec,
          outputPath: masterAudioStereoOrSurroundInput.shape.outputPath,
        },
      },
      async (args) => {
        try {
          return jsonResult(await masterAudioStereoOrSurround(ctx.db.raw, args));
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
