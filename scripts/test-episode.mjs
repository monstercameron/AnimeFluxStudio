import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

// Exercise the public stdio interface against a disposable production and real FFmpeg.
const repo=fileURLToPath(new URL('../',import.meta.url)),tmp=mkdtempSync(path.join(tmpdir(),'anime-episode-'));
const processOptions={cwd:tmp,windowsHide:true};
const ff=(...args)=>execFileSync('ffmpeg',['-v','error','-nostdin',...args],{...processOptions,maxBuffer:20*1024*1024});
let client;
async function connect(){
  client=new Client({name:'episode-integration',version:'1'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:['--import',import.meta.resolve('tsx'),path.join(repo,'mcp/server.ts')],
    cwd:tmp,env:{...process.env,ANIME_BONES_DB_PATH:path.join(tmp,'test.sqlite'),ANIME_BONES_SERIES:'main'},stderr:'pipe'}));
  await client.listTools();
}
async function raw(name,args={}){return client.callTool({name,arguments:args},undefined,{timeout:90000});}
async function call(name,args={}){const out=await raw(name,args);assert(!out.isError,out.content[0].text);return out.structuredContent;}
async function wait(id){
  for(let i=0;i<300;i++){
    const job=await call('get_sequence_export',{jobId:id});
    if(['failed','complete','cancelled'].includes(job.status))return job;
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  throw Error('Timed out waiting for '+id);
}
try{
  mkdirSync(path.join(tmp,'assets'));
  ff('-f','lavfi','-i','testsrc2=s=160x90:r=24:d=4','-c:v','libx264','assets/camera.mp4');
  ff('-f','lavfi','-i','aevalsrc=0.20*sin(2*PI*500*t)|0.10*sin(2*PI*750*t):s=48000:d=1','-c:a','pcm_f32le','assets/tone.wav');
  ff('-f','lavfi','-i',"aevalsrc='0.6*sin(2*PI*1900*t)*(between(t,0.25,0.3)+between(t,0.75,0.8))':s=48000:d=1",'-c:a','pcm_f32le','assets/hits.wav');
  await connect();
  const hits=await call('analyze_audio',{path:'assets/hits.wav',frameRate:24,includeImage:false});
  assert.deepEqual(hits.attacks.map(h=>h.frame),[6,18]);assert(hits.attacks.every((h,i)=>Math.abs(h.seconds-(.25+i*.5))<=.005));
  const dryArgs={path:'assets/tone.wav',sourceIn:.125,sourceOut:.875};
  const dry=await call('create_sound_variation',dryArgs);
  const decoded=source=>ff('-i',source,'-f','f32le','-');
  const dryPcm=decoded(dry.path);assert.deepEqual(dryPcm,decoded(dryArgs.path).subarray(6000*8,42000*8));
  assert.equal((await call('create_sound_variation',dryArgs)).path,dry.path);
  const raised=await call('create_sound_variation',{...dryArgs,semitones:12,speed:1.5});
  assert.equal(raised.duration,.5);assert.equal(raised.channels,2);assert.equal(raised.sampleRate,48000);
  const shifted=decoded(raised.path);assert.equal(shifted.length,24000*8);
  for(const [channel,frequency] of [[0,1000],[1,1500]]){
    let crossings=0;for(let i=4800;i<14400;i++){
      if(shifted.readFloatLE((i-1)*8+channel*4)<=0 && shifted.readFloatLE(i*8+channel*4)>0)crossings++;
    }
    assert(Math.abs(crossings*5-frequency)<=10,'Unexpected shifted frequency '+crossings*5);
  }
  const filtered=await call('create_sound_variation',{...dryArgs,lowpassHz:100});
  const filteredPcm=decoded(filtered.path);let dryEnergy=0,wetEnergy=0;
  for(let i=2000*8;i<filteredPcm.length;i+=8){wetEnergy+=filteredPcm.readFloatLE(i)**2;dryEnergy+=dryPcm.readFloatLE(i)**2;}
  assert(10*Math.log10(wetEnergy/dryEnergy)<-24);
  assert((await raw('create_sound_variation',{...dryArgs,highpassHz:1500,lowpassHz:500})).isError);
  assert((await raw('create_sound_variation',{...dryArgs,sourceOut:2})).isError);
  const {cutId,revision}=await call('create_episode_cut',{name:'Mix rehearsal'});
  const edit=(revision,operations)=>call('edit_episode_timeline',{cutId,revision,operations});
  const cut=await edit(revision,[
    {op:'add',as:'picture',path:'assets/camera.mp4'},
    {op:'add_marker',as:'entrance',frame:24,label:'Entrance'},
    {op:'add_audio',as:'score',role:'music',path:'assets/tone.wav',label:'Ostinato',at:0,sourceIn:.125,sourceOut:.625,length:4,loop:true},
    {op:'add_audio',as:'line',role:'dialogue',path:'assets/tone.wav',label:'Scratch line',text:'There you are.',atMarker:'entrance',length:.5},
    {op:'add_audio',as:'ring',role:'sfx',path:'assets/tone.wav',label:'Ring',at:1.25,length:.25,balance:1,fadeOut:.125},
    {op:'caption_dialogue'},{op:'settings',ducking:{enabled:true,reductionDb:12,attack:.1,release:.25},resolution:480},
  ]);
  assert.equal(cut.operationsApplied,7);
  const rev=cut.revision,overview=await call('get_episode_overview',{cutId});assert.equal(overview.totalFrames,96);
  assert.deepEqual(overview.audioCues,{dialogue:1,music:1,sfx:1});assert.equal((await call('get_video_sequence')).clips.length,0);
  const preflight=await call('preflight_episode_cut',{cutId,revision:rev});assert(preflight.ready && !preflight.issues.length);
  const before=await call('get_episode_range',{cutId,revision:rev,startFrame:24,endFrame:36,limit:2});assert.equal(before.nextOffset,2);
  const rest=await call('get_episode_range',{cutId,revision:rev,startFrame:24,endFrame:36,offset:2});assert.equal(before.items.length+rest.items.length,before.total);
  const checkpoint=await call('checkpoint_episode_cut',{cutId,revision:rev,label:'First pass'});
  const invalid=await raw('edit_episode_timeline',{cutId,revision:rev,operations:[{op:'remove_audio',cue:cut.aliases.line},{op:'remove',clip:'absent'}]});assert(invalid.isError);
  const moved=await edit(rev,[{op:'update_audio',cue:cut.aliases.line,at:2,text:'Listen.'}]);
  const movedCut=await call('get_video_sequence',{cutId});assert.equal(movedCut.layers[0].start,2);assert.equal(movedCut.layers[0].text,'Listen.');
  const stale=await raw('start_sequence_export',{cutId,revision:rev});assert(stale.isError);
  const restored=await call('restore_episode_checkpoint',{cutId,revision:moved.revision,checkpointId:checkpoint.checkpointId});
  const current=restored.revision;
  const levels=(stem,startSeconds,windowSeconds=.125)=>call('analyze_sequence_audio',{cutId,revision:current,startSeconds,windowSeconds,stem,includeImage:false});
  const bed=await levels('music',.5),duck=await levels('music',1.125),tail=await levels('music',1.875),sfx=await levels('sfx',1.25);
  assert(Math.abs(bed.rmsDbfs-duck.rmsDbfs-12)<.15);assert(Math.abs(bed.rmsDbfs-tail.rmsDbfs)<.15);
  assert.equal(sfx.channelLevels[0].peakDbfs,null);assert(sfx.channelLevels[1].peakDbfs>-25);
  const image=await raw('review_episode_frames',{cutId,revision:current,frames:[0,24,95]});
  assert(!image.isError,image.content[0].text);assert(image.content.some(b=>b.type==='image' && b.mimeType==='image/jpeg'));
  const job=await call('start_sequence_export',{cutId,revision:current,stem:'music',range:{startFrame:24,endFrame:30}});
  await client.close();await connect();
  const output=await wait(job.jobId);assert.equal(output.status,'complete',output.error);
  assert.equal(output.cutId,cutId);assert.equal(output.revision,current);assert.equal(output.sourceFps,24);
  assert.deepEqual(output.settings.range,{startFrame:24,endFrame:30});
  const pcm=ff('-i',output.path,'-f','f32le','-');assert.equal(pcm.length,12000*2*4);
  const dub=await call('start_sequence_export',{cutId,revision:current,stem:'music_effects',range:{startFrame:24,endFrame:30}});
  const dubFile=await wait(dub.jobId);assert.equal(dubFile.status,'complete',dubFile.error);
  // This range contains voice and score. The effects cue begins at its exclusive end.
  assert.deepEqual(ff('-i',dubFile.path,'-f','f32le','-'),pcm);
  let squares=0;for(let i=0;i<pcm.length;i+=8)squares+=pcm.readFloatLE(i)**2;
  assert(Math.abs(10*Math.log10(squares/(pcm.length/8))-duck.channelLevels[0].rmsDbfs)<.15);
  const cancelling=await call('start_sequence_export',{cutId,revision:current});await call('cancel_sequence_export',{jobId:cancelling.jobId});
  assert.equal((await wait(cancelling.jobId)).status,'cancelled');
  const presets=await call('list_delivery_presets',{cutId});assert.equal(presets.youtube.videoKbps,2500);
  for(const [deliveryPreset,codec] of [['youtube_sdr','h264'],['mp4_av1','av1'],['mp4_hevc','hevc'],['mp4_evc','evc']]){
    const cap=await call('check_video_encoder',{cutId,deliveryPreset,encoder:'auto'});
    if(!cap.available && deliveryPreset!=='youtube_sdr'){console.log('Optional codec unavailable:',deliveryPreset,cap.reason);continue;}
    assert(cap.available,cap.reason);
    const start=await call('start_sequence_export',{cutId,revision:current,deliveryPreset,range:{startFrame:0,endFrame:12}});
    const job=await wait(start.jobId);assert.equal(job.status,'complete',job.error);
    const streams=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',job.path],processOptions)).streams;
    assert.equal(streams[0].codec_name,codec);assert.equal(+streams[0].nb_frames,12);assert.equal(+streams[1].duration,.5);
    if(deliveryPreset==='youtube_sdr'){assert.equal(streams[0].color_space,'bt709');assert.equal(streams[0].has_b_frames,2);assert.equal(streams[1].profile,'LC');}
    if(deliveryPreset==='mp4_evc'){
      const viewers=await Promise.all([call('prepare_video_review',{path:job.path}),call('prepare_video_review',{path:job.path})]);
      assert.equal(viewers[0].url,viewers[1].url);
      const proxy=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',viewers[0].url.slice(1)],processOptions)).streams;
      assert.equal(proxy[0].codec_name,'h264');assert.equal(+proxy[0].nb_frames,12);assert.equal(+proxy[1].sample_rate,48000);
    }
    ff('-xerror','-i',job.path,'-f','null','-');
  }
  const automate=await edit(current,[{op:'update_audio',cue:cut.aliases.score,gainPoints:[{at:0,gainDb:-12},{at:.375,gainDb:-12},{at:.625,gainDb:0},{at:3,gainDb:0}]}]);
  const automated=(startSeconds)=>call('analyze_sequence_audio',{cutId,revision:automate.revision,stem:'music',startSeconds,windowSeconds:.025,includeImage:false});
  const [quiet,rise,full]=await Promise.all([automated(.25),automated(.4875),automated(.7)]);
  assert(Math.abs(full.rmsDbfs-quiet.rmsDbfs-12)<.2);
  assert(Math.abs(full.rmsDbfs-rise.rmsDbfs-6)<.25);
  const invalidCurve=await raw('edit_episode_timeline',{cutId,revision:automate.revision,operations:[{op:'update_audio',cue:cut.aliases.score,gainPoints:[{at:1,gainDb:0},{at:1,gainDb:-3}]}]});
  assert(invalidCurve.isError);
  const loud=await call('measure_episode_loudness',{cutId,revision:automate.revision,stem:'music',target:{targetLufs:-5,ceilingDbtp:-12}});
  assert(loud.integratedLufs<0 && loud.truePeakDbtp>loud.integratedLufs && loud.loudnessRangeLu>=0);
  assert(loud.gainAdvice.peakLimited);assert.equal(loud.gainAdvice.predictedPeakDbtp,-12);
  const silence=await call('measure_episode_loudness',{cutId,revision:automate.revision,stem:'dialogue',startSeconds:2,windowSeconds:1});
  assert.equal(silence.integratedLufs,null);assert.equal(silence.truePeakDbtp,null);
  const delivered=await call('measure_delivery_loudness',{jobId:job.jobId});
  assert.equal(delivered.integratedLufs,null);assert(delivered.truePeakDbtp<0);
  async function stemBytes(revision){
    const started=await call('start_sequence_export',{cutId,revision,stem:'music'}),job=await wait(started.jobId);
    assert.equal(job.status,'complete',job.error);return ff('-i',job.path,'-f','f32le','-');
  }
  const faded=await edit(automate.revision,[{op:'update_audio',cue:cut.aliases.score,fadeIn:2.8,fadeOut:3.2}]);
  const baseline=await stemBytes(faded.revision);
  const split=await edit(faded.revision,[{op:'split_audio',cue:cut.aliases.score,at:.517,rightAs:'loop'},
    {op:'split_audio',cue:'loop',at:2.173,rightAs:'release'},{op:'split_audio',cue:cut.aliases.line,at:1.2,rightAs:'words'}]);
  const editedPcm=await stemBytes(split.revision);
  assert.equal(editedPcm.length,baseline.length);
  for(let i=0;i<baseline.length;i+=4)assert(Math.abs(editedPcm.readFloatLE(i)-baseline.readFloatLE(i))<.000001);
  const trimmed=await edit(split.revision,[{op:'trim_audio',cue:split.aliases.loop,from:.1,to:.97}]);
  const final=await call('get_video_sequence',{cutId});
  assert.equal(final.audioCues.find(c=>c.id===split.aliases.loop).at,.617);
  assert.equal(final.layers.find(l=>l.cueId===split.aliases.words).start,1.2);
  const trimmedPcm=await stemBytes(trimmed.revision);
  for(let frame=0;frame<baseline.length/8;frame++){
    const gap=frame>=24816 && frame<29616 || frame>=71376 && frame<104304;
    for(let ch=0;ch<2;ch++){const byte=frame*8+ch*4;assert(Math.abs(trimmedPcm.readFloatLE(byte)-(gap?0:baseline.readFloatLE(byte)))<.000001);}
  }
  // Exercises section boundaries whose picture frames span fractional numbers of PCM samples.
  const ntsc=await call('create_episode_cut',{name:'Drop frame timing'});
  const fps=30000/1001;
  const fractional=await call('edit_episode_timeline',{cutId:ntsc.cutId,revision:ntsc.revision,operations:[
    {op:'settings',fps:29.97,resolution:480},
    ...Array.from({length:14},(_,i)=>({op:'add',path:'assets/camera.mp4',start:.1,end:.1+(5+i%3)/fps})),
    {op:'add_audio',role:'music',path:'assets/tone.wav',at:0,loop:true,length:2.7}]});
  const overviewN=await call('get_episode_overview',{cutId:ntsc.cutId});assert.equal(overviewN.fps,fps);
  const fullN=await call('start_sequence_export',{cutId:ntsc.cutId,revision:fractional.revision,deliveryPreset:'youtube_sdr'});
  const playedN=await wait(fullN.jobId);assert.equal(playedN.status,'complete',playedN.error);
  const probeN=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',playedN.path],processOptions)).streams;
  assert.equal(+probeN[0].nb_frames,overviewN.totalFrames);assert.equal(probeN[0].avg_frame_rate,'30000/1001');
  const rawN=await call('start_sequence_export',{cutId:ntsc.cutId,revision:fractional.revision,stem:'mix'});
  const waveN=await wait(rawN.jobId);assert.equal(waveN.status,'complete',waveN.error);
  assert.equal(ff('-i',waveN.path,'-f','f32le','-').length,Math.round(overviewN.totalFrames*48000/fps)*8);
  const ripple=await call('create_episode_cut',{name:'Ripple',from:{cutId,revision:trimmed.revision}});
  const beforeRipple=await call('get_video_sequence',{cutId:ripple.cutId});
  const withMarkers=await call('edit_episode_timeline',{cutId:ripple.cutId,revision:ripple.revision,operations:[
    {op:'add_marker',frame:39,label:'In range'},{op:'add_marker',frame:75,label:'Later hit'},
    {op:'add_layer',content:{kind:'title',text:'Long title',start:1,end:3}}]});
  await call('edit_episode_timeline',{cutId:ripple.cutId,revision:withMarkers.revision,operations:[{op:'ripple_delete',startFrame:30,endFrame:48}]});
  const afterRipple=await call('get_video_sequence',{cutId:ripple.cutId});
  assert.equal(afterRipple.totalFrames,beforeRipple.totalFrames-18);
  assert.deepEqual(afterRipple.markers.map(m=>m.frame),[24,57]);
  assert.equal(afterRipple.layers.find(l=>l.text==='Long title').end,2.25);
  assert.equal(afterRipple.audioCues.some(c=>c.id===cut.aliases.ring),false);
  assert(afterRipple.layers.filter(l=>l.cueId).every(l=>afterRipple.audioCues.some(c=>c.id===l.cueId && c.at===l.start && c.at+c.length===l.end)));
  const syncCut=await call('create_episode_cut',{name:'Export transient sync'});
  const sync=await call('edit_episode_timeline',{cutId:syncCut.cutId,revision:syncCut.revision,operations:[
    {op:'settings',fps:29.97,resolution:480},{op:'add',path:'assets/camera.mp4',end:2},{op:'add_audio',path:'assets/hits.wav',role:'sfx',at:.5}]});
  const syncJob=await call('start_sequence_export',{cutId:syncCut.cutId,revision:sync.revision,deliveryPreset:'youtube_sdr'});
  const finished=await wait(syncJob.jobId);assert.equal(finished.status,'complete',finished.error);
  const transients=await call('analyze_audio',{path:finished.path,frameRate:29.97,includeImage:false});
  assert.deepEqual(transients.attacks.map(h=>h.frame),[22,37]);assert(transients.attacks.every((h,i)=>Math.abs(h.seconds-(.75+i*.5))<=.0051));
  const mastered=await call('start_sequence_export',{cutId:ntsc.cutId,revision:fractional.revision,
    mastering:{targetLufs:-19,ceilingDbtp:-2,rangeLu:9},deliveryPreset:'youtube_sdr'});
  const masterJob=await wait(mastered.jobId);assert.equal(masterJob.status,'complete',masterJob.error);
  assert(Math.abs(masterJob.masteringReport.after.integratedLufs+19)<1);
  assert(masterJob.masteringReport.after.truePeakDbtp<=-2);
  const masterMeter=await call('measure_delivery_loudness',{jobId:masterJob.jobId});
  assert.equal(masterMeter.integratedLufs,masterJob.masteringReport.after.integratedLufs);
  const silentMaster=await call('start_sequence_export',{cutId:syncCut.cutId,revision:sync.revision,stem:'mix',range:{startFrame:0,endFrame:10},
    mastering:{targetLufs:-19,ceilingDbtp:-1,rangeLu:11}});
  const silentJob=await wait(silentMaster.jobId);assert.equal(silentJob.status,'complete',silentJob.error);
  assert.equal(silentJob.masteringReport.method,'silent');assert.equal(silentJob.masteringReport.after.truePeakDbtp,null);
  ff('-i','assets/camera.mp4','-i','assets/tone.wav','-map','0:v:0','-map','1:a:0','-c','copy','assets/sync-sound.mov');
  const imported=await call('import_video_source',{filePath:path.join(tmp,'assets/sync-sound.mov')});
  assert.equal((await call('inspect_video_source',{path:imported.path})).channels,2);
  const record=await call('create_episode_cut',{name:'Detached production audio'});
  const act=(revision,operations)=>call('edit_episode_timeline',{cutId:record.cutId,revision,operations});
  const embedded=await act(record.revision,[{op:'settings',fps:29.97,resolution:480,gainDb:2,balance:-.1},
    {op:'add',path:'assets/camera.mp4',end:.05},{op:'add',as:'camera',path:imported.path,start:.167,end:1.137,gainDb:-4,balance:.3}]);
  const syncRender=await call('render_video_sequence',{cutId:record.cutId,revision:embedded.revision,mode:'preview'});
  assert.equal(syncRender.deliveryPreset,'mp4_h264');
  async function soundBytes(revision,stem){
    const job=await call('start_sequence_export',{cutId:record.cutId,revision,stem});
    const done=await wait(job.jobId);assert.equal(done.status,'complete',done.error);
    return ff('-i',done.path,'-f','f32le','-');
  }
  const original=await soundBytes(embedded.revision,'mix');
  const detached=await act(embedded.revision,[{op:'detach_clip_audio',clip:embedded.aliases.camera,role:'sfx',as:'isolated'}]);
  const detachedSeq=await call('get_video_sequence',{cutId:record.cutId});
  assert(detachedSeq.clips[1].mute);assert.equal(detachedSeq.audioCues[0].detachedFrom,embedded.aliases.camera);
  const double=await raw('edit_episode_timeline',{cutId:record.cutId,revision:detached.revision,operations:[{op:'detach_clip_audio',clip:embedded.aliases.camera,role:'sfx'}]});assert(double.isError);
  const detachedMix=await soundBytes(detached.revision,'mix');assert.equal(detachedMix.length,original.length);
  for(let i=0;i<original.length;i+=4)assert(Math.abs(original.readFloatLE(i)-detachedMix.readFloatLE(i))<1e-6);
  assert((await soundBytes(detached.revision,'production')).every(b=>b===0));
  assert((await call('list_sequence_exports',{cutId:record.cutId})).jobs.every(j=>j.cutId===record.cutId));
  const subtitles=await call('create_episode_cut',{name:'Caption interchange',from:{cutId,revision:trimmed.revision}});
  const importSubs=(revision,content,mode='append')=>call('import_episode_captions',{cutId:subtitles.cutId,revision,content,mode});
  const webvtt='\uFEFFWEBVTT\r\n\r\nNOTE captions from a review session\r\n\r\nspotting-1\r\n00:00.125 --> 00:00.750 align:start\r\n<v Eli>Wait &amp; <i>listen</i>.\r\n\r\n00:01.000 --> 00:02.125\r\n[Blade rings]\r\n';
  const importedSubs=await importSubs(subtitles.revision,webvtt);assert.equal(importedSubs.added,2);
  const matches=await call('search_episode_timeline',{cutId:subtitles.cutId,revision:importedSubs.revision,query:'listen ELI',kind:'layer',limit:1});
  assert.equal(matches.total,1);assert.equal(matches.items[0].startFrame,3);assert.equal(matches.items[0].label,'Eli: Wait & listen.');
  const roundTrip=await call('get_episode_sidecar',{cutId:subtitles.cutId,revision:importedSubs.revision,format:'vtt'});
  assert(roundTrip.text.includes('Wait &amp; listen.'));const again=await importSubs(importedSubs.revision,roundTrip.text,'replace_unlinked');
  assert.equal(again.added,0);assert.equal(again.removed,0);assert.equal(again.revision,importedSubs.revision);
  const bad=await raw('import_episode_captions',{cutId:subtitles.cutId,revision:again.revision,content:'1\n00:02.000 --> 00:01.000\nInvalid duration',mode:'replace_unlinked'});assert(bad.isError);
  const subNext=await importSubs(again.revision,'1\n00:00:02,125 --> 00:00:02,500\nNew standalone line.','replace_unlinked');
  assert.equal(subNext.removed,2);const afterSubs=await call('get_video_sequence',{cutId:subtitles.cutId});
  assert(afterSubs.layers.some(l=>l.cueId));assert.equal(afterSubs.layers.filter(l=>l.kind==='subtitle' && !l.cueId).length,1);
  const dissolve=await call('create_episode_cut',{name:'Music handoff'});
  const musicEdit=(revision,operations)=>call('edit_episode_timeline',{cutId:dissolve.cutId,revision,operations});
  const routes=await musicEdit(dissolve.revision,[{op:'add',path:'assets/camera.mp4',end:3},
    {op:'add_audio',as:'out',path:'assets/tone.wav',role:'music',loop:true,length:2,at:0,balance:-1},
    {op:'add_audio',as:'in',path:'assets/tone.wav',role:'music',loop:true,length:2,at:1,balance:1}]);
  let musicRev=routes.revision;
  const sourcePCM=ff('-i','assets/tone.wav','-f','f32le','-');
  for(const curve of ['linear','equal_power']){
    const crossed=await musicEdit(musicRev,[{op:'crossfade_audio',outgoing:routes.aliases.out,incoming:routes.aliases.in,curve}]);
    musicRev=crossed.revision;
    const start=await call('start_sequence_export',{cutId:dissolve.cutId,revision:musicRev,stem:'music'}),job=await wait(start.jobId);
    assert.equal(job.status,'complete',job.error);
    const wave=ff('-i',job.path,'-f','f32le','-');
    for(let i=0;i<48000;i+=19){
      const t=i/48000,go=curve==='linear'?1-t:Math.cos(Math.PI*t/2),come=curve==='linear'?t:Math.sin(Math.PI*t/2);
      assert(Math.abs(wave.readFloatLE((i+48000)*8)-sourcePCM.readFloatLE(i*8)*go)<1e-6);
      assert(Math.abs(wave.readFloatLE((i+48000)*8+4)-sourcePCM.readFloatLE(i*8+4)*come)<1e-6);
    }
  }
  const spotSession=await call('create_episode_cut',{name:'Review room',from:{cutId:dissolve.cutId,revision:musicRev}});
  const notesEdit=(revision,operations)=>call('edit_episode_timeline',{cutId:spotSession.cutId,revision,operations});
  const notes=await notesEdit(spotSession.revision,[{op:'add_review_note',frame:12,endFrame:48,area:'sfx',text:'Give the blade reflection more weight.',as:'ring'},
    {op:'add_review_note',frame:52,area:'dialogue',text:'Check the entrance.'}]);
  const openNotes=await call('list_episode_review_notes',{cutId:spotSession.cutId,area:'sfx'});assert.equal(openNotes.total,1);
  assert.equal(openNotes.notes[0].id,notes.aliases.ring);assert.equal(openNotes.notes[0].endFrame,48);
  const addressed=await notesEdit(notes.revision,[{op:'ripple_delete',startFrame:18,endFrame:30},
    {op:'update_review_note',marker:notes.aliases.ring,status:'resolved',resolution:'Pitched down the reflection.'}]);
  const resolved=await call('list_episode_review_notes',{cutId:spotSession.cutId,status:'resolved'});
  assert.deepEqual([resolved.notes[0].startFrame,resolved.notes[0].endFrame],[12,36]);
  const hitNote=await call('search_episode_timeline',{cutId:spotSession.cutId,kind:'marker',query:'resolved pitched',startFrame:34,endFrame:36});assert.equal(hitNote.total,1);
  assert((await raw('list_episode_review_notes',{cutId:spotSession.cutId,revision:notes.revision})).isError);
  const reopened=await notesEdit(addressed.revision,[{op:'update_review_note',marker:notes.aliases.ring,status:'open'}]);
  const spotNotes=await call('list_episode_review_notes',{cutId:spotSession.cutId,revision:reopened.revision});
  assert.deepEqual(spotNotes.notes.map(n=>n.startFrame),[12,40]);assert(!spotNotes.notes[0].resolution);
  const indexed=await notesEdit(reopened.revision,[{op:'add_audio',role:'sfx',path:'assets/tone.wav',label:'Pickup 1',text:'Room 93',at:0},
    {op:'add_audio',as:'exact',role:'sfx',path:'assets/tone.wav',label:'Pickup 93',at:1}]);
  const lookup=await call('search_episode_timeline',{cutId:spotSession.cutId,revision:indexed.revision,query:'Pickup 93',kind:'audio'});
  assert.equal(lookup.total,2);assert.equal(lookup.items[0].id,indexed.aliases.exact);
  const qc=await call('create_episode_cut',{name:'Dialogue balance'});
  const boards=await call('create_episode_cut',{name:'Sound-first animatic'});
  const blocked=await call('edit_episode_timeline',{cutId:boards.cutId,revision:boards.revision,operations:[
    {op:'settings',fps:29.97},{op:'add_placeholder',as:'slot',label:'Door opens',frames:39},
    {op:'add_placeholder',label:'Corridor',frames:17},{op:'add_audio',role:'sfx',path:'assets/hits.wav',at:.25},{op:'add_marker',frame:29,label:'Contact'}]});
  const firstBoard=await call('get_video_sequence',{cutId:boards.cutId});assert.equal(firstBoard.totalFrames,56);
  assert(firstBoard.clips[0].placeholder);assert.equal(firstBoard.clips[0].label,'Door opens');
  assert((await raw('edit_episode_timeline',{cutId:boards.cutId,revision:blocked.revision,operations:[
    {op:'replace_clip_source',clip:blocked.aliases.slot,path:'assets/camera.mp4',sourceIn:3.9}]})).isError);
  await call('edit_episode_timeline',{cutId:boards.cutId,revision:blocked.revision,operations:[
    {op:'replace_clip_source',clip:blocked.aliases.slot,path:'assets/camera.mp4',sourceIn:.5}]});
  const animated=await call('get_video_sequence',{cutId:boards.cutId});assert.equal(animated.totalFrames,56);
  assert.equal(animated.clips[0].placeholder,undefined);assert.equal(animated.clips[0].id,blocked.aliases.slot);assert.equal(animated.clips[0].start,.5);
  assert.equal(animated.clips[1].timelineStartFrame,39);assert.deepEqual(animated.markers,firstBoard.markers);assert.deepEqual(animated.audioCues,firstBoard.audioCues);
  assert((await call('preflight_episode_cut',{cutId:boards.cutId,revision:animated.revision})).ready);
  const spot=await call('edit_episode_timeline',{cutId:qc.cutId,revision:qc.revision,operations:[
    {op:'add',path:'assets/camera.mp4',end:3},{op:'add_audio',path:'assets/tone.wav',role:'music',at:0,loop:true,length:2,gainDb:-6},
    {op:'add_audio',path:'assets/tone.wav',role:'dialogue',label:'Clear voice',at:0,length:.75},
    {op:'add_audio',path:'assets/tone.wav',role:'dialogue',label:'Covered voice',at:.8,length:.75,gainDb:-18},
    {op:'add_audio',path:'assets/tone.wav',role:'dialogue',label:'Quiet background',at:2,length:.6},
    {op:'add_audio',path:'assets/tone.wav',role:'dialogue',label:'Muted alternate',at:.35,length:.15,mute:true}]});
  async function qcStem(stem,range){const job=await call('start_sequence_export',{cutId:qc.cutId,revision:spot.revision,stem,range});assert.equal((await wait(job.jobId)).status,'complete');return job.jobId;}
  const dialogueJobId=await qcStem('dialogue'),backgroundJobId=await qcStem('music_effects');
  const checkBalance=await call('review_episode_dialogue_balance',{dialogueJobId,backgroundJobId,minimumMarginDb:5,limit:2});
  assert.equal(checkBalance.nextOffset,2);assert.equal(checkBalance.counts.below_target,1);assert.equal(checkBalance.counts.muted,1);
  assert.equal(checkBalance.counts.background_silent,1);assert.equal(checkBalance.counts.above_target,1);
  assert(Math.abs(checkBalance.lines[0].marginDb-6)<.11);
  const quietLine=await call('review_episode_dialogue_balance',{dialogueJobId,backgroundJobId,minimumMarginDb:5,status:'below_target'});
  assert.equal(quietLine.lines[0].label,'Covered voice');assert(Math.abs(quietLine.lines[0].marginDb+12)<.11);
  assert(Math.abs(quietLine.lines[0].belowMarginSeconds-.75)<1e-6);
  const excerptBed=await qcStem('music_effects',{startFrame:12,endFrame:48});
  assert((await raw('review_episode_dialogue_balance',{dialogueJobId,backgroundJobId:excerptBed})).isError);
  await call('edit_episode_timeline',{cutId:qc.cutId,revision:spot.revision,operations:[{op:'add_marker',label:'New revision',frame:4}]});
  assert((await raw('review_episode_dialogue_balance',{dialogueJobId,backgroundJobId})).isError);
  console.log('Episode MCP integration passed: bounded edits, dialogue balance, crossfades, detached sound, captions, range exports, checkpoints, frame review and cancellation.');
}finally{
  await client?.close();rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
