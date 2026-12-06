import {forwardRef,useEffect,useRef,useState,type VideoHTMLAttributes} from 'react';
import {trpc} from '../core/sqliteClient';

export function browserReview(path:string){return trpc.prepareVideoReview.mutate({path}).then(r=>r.url);}
// Share preparation between the active picture, its transition handle and the source monitor.
const sources=new Map<string,{at:number;request:Promise<string|null>}>();
export function reviewSource(path:string){
  const item=sources.get(path);
  if(item && Date.now()-item.at<300000)return item.request;
  const request=trpc.colorReviewSource.mutate({path}).then(r=>r.url).catch(()=>{sources.delete(path);return null;});
  sources.set(path,{at:Date.now(),request});
  if(sources.size>128)sources.delete(sources.keys().next().value!);
  return request;
}
type Props=VideoHTMLAttributes<HTMLVideoElement>&{path?:string;failed:(message:string)=>void};
export const ReviewVideo=forwardRef<HTMLVideoElement,Props>(function ReviewVideo({path,src,failed,onLoadedMetadata,...props},ref){
  const [proxy,setProxy]=useState(''),[pending,setPending]=useState(false);
  const [checked,setChecked]=useState(!path);
  const asked=useRef(false),alive=useRef(true);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  useEffect(()=>{
    if(!path)return;
    let active=true;
    void reviewSource(path).then(url=>{if(active){if(url){asked.current=true;setProxy(url);}setChecked(true);}});
    return ()=>{active=false;};
  },[path]);
  function retry(){
    if(asked.current){if(proxy)failed('Could not play the browser preview.');return;}
    if(!path){failed('The browser could not open this video.');return;}
    asked.current=true;setPending(true);
    void browserReview(path).then(url=>{if(alive.current)setProxy(url);}).catch(e=>{if(alive.current)failed(e.message);})
      .finally(()=>{if(alive.current)setPending(false);});
  }
  return <><video ref={ref} {...props} src={checked?(proxy || src):undefined} onError={retry} onLoadedMetadata={e=>{
    if(!e.currentTarget.videoWidth){retry();return;}onLoadedMetadata?.(e);
  }}/>{(pending || !checked) && <span className="cut-proxy-status" role="status">Preparing browser preview…</span>}</>;
});
