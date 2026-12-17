import '../server/localEnv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { AnimeFluxDB } from '../server/db';
import { dbFileIn } from '../server/legacyName';
import { registerModules, McpToolModule } from './registry';
import { registerResources } from './resources';
import { shotsModule } from './tools/shots';
import { actorsModule } from './tools/actors';
import { keyframesModule } from './tools/keyframes';
import { camerasModule } from './tools/cameras';
import { fxModule } from './tools/fx';
import { seedanceModule } from './tools/seedance';
import { charactersModule } from './tools/characters';
import { audioModule } from './tools/audio';
import { audioIntelModule } from './tools/audioIntel';
import { audioMasteringProModule } from './tools/audioMasteringPro';
import { transcriptModule } from './tools/transcript';
import { videoModule } from './tools/video';
import { videoIntelModule } from './tools/videoIntel';
import { directorStylesModule } from './tools/directorStyles';
import { editingStyleGuideModule } from './tools/editingStyleGuide';
import { satsueiModule } from './tools/satsuei';
import { renderQaGateModule } from './tools/renderQaGate';
import { editorialMacrosModule } from './tools/editorialMacros';
import { episodePlannerModule } from './tools/episodePlanner';
import { typographyModule } from './tools/typography';
import { containerTracksModule } from './tools/containerTracks';
import { styleBibleModule } from './tools/styleBible';
import { sceneV2vChainModule } from './tools/sceneV2vChain';
import { masterQcGateModule } from './tools/masterQcGate';
import { pacingModule } from './tools/pacing';
import { klingPromptModule } from './tools/klingPrompt';
import { visualQaModule } from './tools/visualQa';
import { environmentModule } from './tools/environment';
import { ikModule } from './tools/ik';
import { physicsModule } from './tools/physics';
import { posesModule } from './tools/poses';
import { historyModule } from './tools/history';
import { worldBibleModule } from './tools/worldBible';
import { scriptCheckerModule } from './tools/scriptChecker';
import { collisionModule } from './tools/collision';
import { seriesModule } from './tools/series';
import { galleryModule } from './tools/gallery';
import { sequenceModule } from './tools/sequence';
import { logsModule } from './tools/logs';
import { queueModule } from './tools/queue';
import { setJobSource } from '../server/jobs';
import { scenesModule } from './tools/scenes';
import { createLogger, initLogs, logsDir } from '../server/logger';
import { getActiveSeriesId, pinProcessSeries } from '../server/series';
import { createBackup } from '../server/backups';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DB_PATH =
  process.env.ANIMEFLUX_DB_PATH ?? dbFileIn(path.resolve(__dirname, '..'));

const TOOL_MODULES: McpToolModule[] = [
  shotsModule,
  actorsModule,
  keyframesModule,
  camerasModule,
  fxModule,
  seedanceModule,
  charactersModule,
  environmentModule,
  ikModule,
  physicsModule,
  collisionModule,
  posesModule,
  historyModule,
  worldBibleModule,
  scriptCheckerModule,
  seriesModule,
  audioModule,
  audioIntelModule,
  audioMasteringProModule,
  transcriptModule,
  videoModule,
  videoIntelModule,
  directorStylesModule,
  editingStyleGuideModule,
  satsueiModule,
  renderQaGateModule,
  editorialMacrosModule,
  episodePlannerModule,
  typographyModule,
  containerTracksModule,
  styleBibleModule,
  sceneV2vChainModule,
  masterQcGateModule,
  pacingModule,
  klingPromptModule,
  visualQaModule,
  galleryModule,
  sequenceModule,
  scenesModule,
  logsModule,
  queueModule,
];

const log = createLogger('mcp');

async function main() {
  if (!process.env.ANIMEFLUX_DB_PATH) process.chdir(path.resolve(__dirname,'..'));
  initLogs({ dbPath: DEFAULT_DB_PATH, source: 'mcp' });
  // Renders an agent starts show in the studio's Queue as the agent's
  setJobSource('mcp');
  const db = new AnimeFluxDB(DEFAULT_DB_PATH);
  const server = new McpServer({
    name: 'animeflux-studio',
    version: '0.1.0',
  });

  const ctx = { db };

  // This connection works in its own series: the one named in ANIMEFLUX_SERIES, else the one the
  // studio has open right now. switch_series moves only this connection, so many agents can each
  // work on their own story at once.
  const startSeries = process.env.ANIMEFLUX_SERIES || getActiveSeriesId(db.raw);
  try {
    pinProcessSeries(db.raw, startSeries);
  } catch {
    pinProcessSeries(db.raw, getActiveSeriesId(db.raw));
  }

  // Safety net: snapshot the database every time an MCP client connects
  try {
    // backups.ts logs the file it made
    createBackup(db.raw, db.dbPath, 'mcp-startup', 'auto');
  } catch (err) {
    log.error('backup.failed', err);
  }
  registerModules(server, ctx, TOOL_MODULES);
  registerResources(server, ctx);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  log.info('started', { modules: TOOL_MODULES.length, db: db.dbPath, series: getActiveSeriesId(db.raw), logs: logsDir() });
  // The host reads stderr; one line saying the server is up
  process.stderr.write(`[animeflux-mcp] Stdio MCP server ready (${TOOL_MODULES.length} modules, db: ${db.dbPath})\n`);
}

process.on('uncaughtException', (err) => log.error('uncaught', err));
process.on('unhandledRejection', (reason) => log.error('unhandled-rejection', reason));

main().catch((err) => {
  log.error('startup.failed', err);
  process.exit(1);
});
