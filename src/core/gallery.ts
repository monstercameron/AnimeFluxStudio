const formats = {
  jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp', avif:'image/avif', gif:'image/gif', bmp:'image/bmp',
  mp4:'video/mp4', webm:'video/webm', mov:'video/quicktime', m4v:'video/mp4',
  wav:'audio/wav', mp3:'audio/mpeg', ogg:'audio/ogg', m4a:'audio/mp4', flac:'audio/flac', aac:'audio/aac',
  txt:'text/plain', md:'text/plain',
} as const;
export type AssetKind = 'image' | 'video' | 'audio' | 'text';
export function assetFormat(name:string) {
  const extension=name.split('.').pop()?.toLowerCase();
  if (!name.includes('.') || !extension || !Object.hasOwn(formats,extension)) return null;
  const mime=formats[extension as keyof typeof formats];
  return {extension,mime,kind:mime.split('/')[0] as AssetKind};
}
/** Where a studio file came from, as far as the studio's records (or its name) say. */
export interface GalleryOrigin {
  /** What sort of thing it is, such as "Reference sheet" or "Anime take". */
  what: string;
  /** A name a person can read, such as "Kuro’s reference sheet". */
  title: string;
  characterId?: string;
  characterName?: string;
  shotId?: string;
  shotTitle?: string;
  seriesId?: string;
  seriesName?: string;
  /** The scene its shot plays in, when the shot is in one. */
  sceneId?: string;
  sceneTitle?: string;
  episodeTitle?: string;
  /** Where it sits in the story, in words: "Episode 1, scene 2, shot 1". */
  placeText?: string;
  /** The words it was made from: a prompt, or a line of dialogue. */
  prompt?: string;
  /** What made it: a model, an app, or a voice service. */
  model?: string;
  /** One more fact, such as the size and length of a take. */
  detail?: string;
  /** Tracked generation cost in USD ($0.00 for local renders). */
  costUsd?: number;
  createdAt?: number;
  /** A take the studio recorded as finished, so it is safe to put in a cut. */
  finished?: boolean;
  /** A by-product of making something else, such as a still pulled from a take. */
  working?: boolean;
}

/** What people have said about a file. */
export interface GalleryNote {
  /** 1 to 5 stars, or 0 when not rated. */
  rating: number;
  note: string;
  tags: string[];
  updatedAt: number;
}

export type GalleryItem = {path:string; size:number; modified:number; kind:AssetKind; url?:string; thumbUrl?:string; file?:File; origin?:GalleryOrigin};
