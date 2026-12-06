type ColorTags={space?:string;primaries?:string;transfer?:string};
export function bt709Filter(media:ColorTags,source:string){
  if(media.transfer==='smpte2084' || media.transfer==='arib-std-b67')throw Error('YouTube SDR needs an SDR source. Tone-map this HDR clip before export: '+source);
  const unknown=(s:string|undefined)=>!s || s==='unknown' || s==='reserved';
  return 'colorspace=all=bt709:range=tv:format=yuv420p'+(unknown(media.space)?':ispace=bt709':'')+
    (unknown(media.primaries)?':iprimaries=bt709':'')+(unknown(media.transfer)?':itrc=bt709':'');
}
