import { assetFormat, type GalleryItem } from '../core/gallery';
import { createClientLogger } from '../core/clientLog';

const log = createClientLogger('gallery');

export interface GalleryDirectory extends FileSystemDirectoryHandle {
  values():AsyncIterableIterator<GalleryDirectory | FileSystemFileHandle>;
  queryPermission():Promise<PermissionState>;
  requestPermission():Promise<PermissionState>;
}

// Remember the directory handle, so rescanning reads the originals without copying media.
export async function rememberedFolder(save?:GalleryDirectory):Promise<GalleryDirectory | undefined> {
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const open=indexedDB.open('anime-studio-gallery',1);
    open.onupgradeneeded=()=>open.result.createObjectStore('folders');
    open.onsuccess=()=>resolve(open.result);
    open.onerror=()=>reject(open.error);
  });
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('folders',save?'readwrite':'readonly');
      const store=tx.objectStore('folders');
      const request=save?store.put(save,'selected'):store.get('selected');
      tx.oncomplete=()=>resolve(save ?? request.result);
      tx.onabort=()=>reject(tx.error);
      tx.onerror=()=>reject(tx.error);
    });
  } finally {db.close();}
}

export type FolderScan={name:string; items:GalleryItem[]; skipped:number; handle?:GalleryDirectory};
export let lastFolder:FolderScan | undefined;
export function keepFolder(scan:FolderScan) {lastFolder=scan;}

function addFile(items:GalleryItem[],path:string,file:File) {
  const format=assetFormat(file.name);
  if (format) items.push({path,kind:format.kind,size:file.size,modified:file.lastModified,file});
}
export function scanFiles(files:FileList):FolderScan {
  const items:GalleryItem[]=[];
  for (const file of files) addFile(items,file.webkitRelativePath || file.name,file);
  return {name:files[0]?.webkitRelativePath.split('/')[0] || 'Selected folder',items,skipped:0};
}
export async function scanFolder(handle:GalleryDirectory):Promise<FolderScan> {
  const result:FolderScan={name:handle.name,items:[],skipped:0,handle};
  async function walk(dir:GalleryDirectory,prefix:string) {
    for await (const entry of dir.values()) {
      if (entry.name.startsWith('.')) continue;
      const path=prefix+'/'+entry.name;
      try {
        if (entry.kind==='directory') await walk(entry as GalleryDirectory,path);
        else if (assetFormat(entry.name)) addFile(result.items,path,await (entry as FileSystemFileHandle).getFile());
      } catch (err) {
        result.skipped++;
        log.warn('entry.skipped', { path }, err);
      }
    }
  }
  await walk(handle,handle.name);
  return result;
}
