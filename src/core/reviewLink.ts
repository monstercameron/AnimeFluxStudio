export function episodeReviewPath(seriesId:string,cutId?:string,frame?:number){
  const view=new URLSearchParams();
  view.set('series',seriesId);
  if(cutId)view.set('cut',cutId);
  if(frame!==undefined)view.set('frame',String(frame));
  return '/editor?'+view;
}
