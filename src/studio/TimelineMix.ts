type MixInput=HTMLMediaElement|AudioBufferSourceNode;

// One output bus for the monitor. Each audible source keeps its original L/R
// channels; balancing attenuates the opposite side without cross-feeding it.
export class TimelineMix {
  private bus:GainNode;
  private meters:AnalyserNode[];
  private samples=new Float32Array(1024);
  private inputs=new Map<MixInput,{nodes:AudioNode[];level:GainNode}>();
  constructor(private context:AudioContext,mono:boolean) {
    this.bus=context.createGain();
    this.bus.channelCountMode='explicit';this.bus.channelCount=mono?1:2;
    this.bus.connect(context.destination);
    const stereo=context.createGain();stereo.channelCountMode='explicit';stereo.channelCount=2;
    const split=context.createChannelSplitter(2);this.bus.connect(stereo).connect(split);
    this.meters=[0,1].map(i=>{const node=context.createAnalyser();node.fftSize=this.samples.length;split.connect(node,i);return node;});
  }
  connect(input:MixInput,[l,r]:readonly [number,number]) {
    const existing=this.inputs.get(input);
    if(existing)return existing.level.gain;
    const ctx=this.context;
    const source=input instanceof HTMLMediaElement?ctx.createMediaElementSource(input):input,stereo=ctx.createGain();
    stereo.channelCountMode='explicit';stereo.channelCount=2;
    const split=ctx.createChannelSplitter(2),merge=ctx.createChannelMerger(2);
    source.connect(stereo).connect(split);
    const gains=[l,r].map((gain,i)=>{
      const node=ctx.createGain();node.gain.value=gain;
      split.connect(node,i);node.connect(merge,0,i);return node;
    });
    const level=ctx.createGain();merge.connect(level).connect(this.bus);
    this.inputs.set(input,{nodes:[source,stereo,split,...gains,merge,level],level});
    return level.gain;
  }
  peaks() {
    return this.meters.map(node=>{
      node.getFloatTimeDomainData(this.samples);
      let peak=0;for(const v of this.samples)peak=Math.max(peak,Math.abs(v));
      return peak?20*Math.log10(peak):-Infinity;
    });
  }
  remove(input:MixInput) {this.inputs.get(input)?.nodes.forEach(node=>node.disconnect());this.inputs.delete(input);}
  close() {for(const v of this.inputs.keys())this.remove(v);this.bus.disconnect();this.meters.forEach(n=>n.disconnect());}
}
