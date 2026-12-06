function recordingWav(audio:AudioBuffer):Blob{
  const bytes=new ArrayBuffer(44+audio.length*2),view=new DataView(bytes);
  const tag=(at:number,s:string)=>{for(let i=0;i<s.length;i++)view.setUint8(at+i,s.charCodeAt(i));};
  tag(0,'RIFF');view.setUint32(4,bytes.byteLength-8,true);tag(8,'WAVE');tag(12,'fmt ');view.setUint32(16,16,true);
  view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,audio.sampleRate,true);
  view.setUint32(28,audio.sampleRate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
  tag(36,'data');view.setUint32(40,audio.length*2,true);
  const channels=Array.from({length:audio.numberOfChannels},(_,i)=>audio.getChannelData(i));
  for(let i=0;i<audio.length;i++){
    let value=0;for(const channel of channels)value+=channel[i];
    value=Math.max(-1,Math.min(1,value/channels.length));
    view.setInt16(44+i*2,Math.round(value*(value<0?32768:32767)),true);
  }
  return new Blob([bytes],{type:'audio/wav'});
}

function askForMicrophone(signal:AbortSignal){
  return new Promise<MediaStream>((resolve,reject)=>{
    const cancelled=()=>reject(new DOMException('Recording cancelled.','AbortError'));
    if(signal.aborted){cancelled();return;}
    signal.addEventListener('abort',cancelled,{once:true});
    void navigator.mediaDevices.getUserMedia({video:false,audio:{channelCount:1,echoCancellation:false,noiseSuppression:false,autoGainControl:false}})
      .then(stream=>{
        if(signal.aborted)stream.getTracks().forEach(t=>t.stop());
        else resolve(stream);
      },reject).finally(()=>signal.removeEventListener('abort',cancelled));
  });
}
/** The caller owns the abort signal, including while the permission prompt is pending. */
export async function recordVoice(signal:AbortSignal){
  if(!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder==='undefined')throw Error('This browser cannot record a microphone here. Open the studio on localhost or HTTPS.');
  const stream=await askForMicrophone(signal);
  const stopTracks=()=>stream.getTracks().forEach(t=>t.stop());
  if(signal.aborted){stopTracks();throw new DOMException('Recording cancelled.','AbortError');}
  let ctx:AudioContext|undefined;
  try{
    const recorder=new MediaRecorder(stream);
    ctx=new AudioContext();const source=ctx.createMediaStreamSource(stream),meter=ctx.createAnalyser(),silent=ctx.createGain();
    meter.fftSize=2048;silent.gain.value=0;source.connect(meter).connect(silent).connect(ctx.destination);
    const values=new Float32Array(meter.fftSize),chunks:BlobPart[]=[];
    const stop=()=>{if(recorder.state!=='inactive')recorder.stop();stopTracks();};
    const complete=new Promise<Blob>((resolve,reject)=>{
      recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
      recorder.onerror=()=>{stop();reject(Error('Microphone recording failed.'));};
      recorder.onstop=()=>resolve(new Blob(chunks,{type:recorder.mimeType}));
    }).finally(()=>{
      signal.removeEventListener('abort',stop);stopTracks();void ctx?.close().catch(()=>{});
    });
    // A disconnected device finalizes any audio already captured.
    stream.getAudioTracks()[0]?.addEventListener('ended',stop,{once:true});
    signal.addEventListener('abort',stop,{once:true});recorder.start(500);
    void ctx.resume().catch(()=>{});
    return {stop,complete,peak:()=>{
      meter.getFloatTimeDomainData(values);let peak=0;
      for(const value of values)peak=Math.max(peak,Math.abs(value));
      return peak?Math.max(-60,20*Math.log10(peak)):-60;
    }};
  }catch(error){stopTracks();void ctx?.close().catch(()=>{});throw error;}
}
export async function prepareVoiceTake(blob:Blob){
  const decoder=new OfflineAudioContext(1,1,48000),decoded=await decoder.decodeAudioData(await blob.arrayBuffer());
  if(!decoded.length)throw Error('The recording contains no audio samples.');
  return {wav:recordingWav(decoded),duration:decoded.duration};
}
