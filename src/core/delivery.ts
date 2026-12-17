import {z} from 'zod';

export const deliverySchema=z.enum(['mp4_h264','youtube_sdr','mp4_av1','mp4_hevc','mp4_evc']);
export type Delivery=z.infer<typeof deliverySchema>;
export const deliveryNames:Record<Delivery,string>={
  mp4_h264:'MP4 · H.264',youtube_sdr:'YouTube · SDR upload',mp4_av1:'MP4 · AV1',mp4_hevc:'MP4 · HEVC (H.265)',mp4_evc:'MP4 · MPEG-5 EVC',
};
export const subtitleModeSchema=z.enum(['burn','soft','both']);
export type SubtitleMode=z.infer<typeof subtitleModeSchema>;
export const subtitleModeNames:Record<SubtitleMode,string>={
  burn:'Burned-in subtitles',soft:'Native MP4 soft subtitles (toggleable)',both:'Burned-in + native MP4 soft subtitles',
};
export const encoderMode=z.enum(['auto','nvenc','cpu']);
export const masteringSchema=z.object({targetLufs:z.number().min(-70).max(-5),ceilingDbtp:z.number().min(-9).max(0),
  rangeLu:z.number().min(1).max(50).default(11)}).strict();
export type Mastering=z.infer<typeof masteringSchema>;
export const deliveryCodec={mp4_h264:'h264',youtube_sdr:'h264',mp4_av1:'av1',mp4_hevc:'hevc',mp4_evc:'evc'} as const;
export function youtubeVideoKbps(shortEdge:number,fps:number){
  const rates=shortEdge>=2160?[40000,60000]:shortEdge>=1440?[16000,24000]:shortEdge>=1080?[8000,12000]:shortEdge>=720?[5000,7500]:shortEdge>=480?[2500,4000]:[1000,1500];
  return rates[fps>30?1:0];
}
