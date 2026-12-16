import { PropId } from './types';

export type PropCategory = 'None' | 'Samurai' | 'Blade' | 'Firearm' | 'Tech' | 'Everyday' | 'Magic';

export interface PropDef {
  id: PropId;
  name: string;
  category: PropCategory;
  promptPhrase: string;
  hasSmear?: boolean;
}

export const PROP_LIBRARY: PropDef[] = [
  { id: 'none', name: 'Empty Hand', category: 'None', promptPhrase: '' },

  // Samurai & Feudal Japan
  { id: 'katana', name: 'Katana', category: 'Samurai', promptPhrase: 'wielding katana', hasSmear: true },
  { id: 'bokken', name: 'Bokken (Wooden Sword)', category: 'Samurai', promptPhrase: 'wielding wooden bokken sparring sword', hasSmear: true },
  { id: 'wakizashi', name: 'Wakizashi (Short Sword)', category: 'Samurai', promptPhrase: 'wielding short wakizashi blade', hasSmear: true },
  { id: 'odachi', name: 'Odachi / Nodachi (Long Blade)', category: 'Samurai', promptPhrase: 'wielding extra-long two-handed odachi blade', hasSmear: true },
  { id: 'saya', name: 'Katana Scabbard (Saya)', category: 'Samurai', promptPhrase: 'gripping lacquered katana scabbard (saya)' },
  { id: 'naginata', name: 'Samurai Naginata (Polearm)', category: 'Samurai', promptPhrase: 'wielding long curved samurai naginata polearm', hasSmear: true },
  { id: 'yari', name: 'Samurai Yari (Spear)', category: 'Samurai', promptPhrase: 'wielding long samurai yari spear', hasSmear: true },
  { id: 'bo_staff', name: 'Wooden Bo Staff', category: 'Samurai', promptPhrase: 'wielding traditional wooden bo staff', hasSmear: true },
  { id: 'kanabo', name: 'Spiked Iron Kanabo (War Club)', category: 'Samurai', promptPhrase: 'wielding heavy spiked iron kanabo war club', hasSmear: true },
  { id: 'yumi', name: 'Japanese Yumi (Longbow)', category: 'Samurai', promptPhrase: 'drawing tall asymmetric Japanese yumi longbow' },
  { id: 'kunai', name: 'Shinobi Kunai', category: 'Samurai', promptPhrase: 'holding throwing kunai', hasSmear: true },
  { id: 'shuriken', name: 'Four-Point Shuriken', category: 'Samurai', promptPhrase: 'holding four-point steel shuriken throwing star' },
  { id: 'tessen', name: 'Iron War Fan (Tessen)', category: 'Samurai', promptPhrase: 'holding open samurai iron war fan' },
  { id: 'paper_lantern', name: 'Chochin Paper Lantern', category: 'Samurai', promptPhrase: 'carrying glowing Japanese chochin paper lantern on handle' },
  { id: 'sake_gourd', name: 'Ronin Sake Gourd (Hyotan)', category: 'Samurai', promptPhrase: 'holding traditional calabash sake gourd' },
  { id: 'scroll', name: 'Shinobi / Samurai Scroll', category: 'Samurai', promptPhrase: 'holding rolled Japanese scroll with ribbon seal' },
  { id: 'kasa_hat', name: 'Ronin Bamboo Hat (Kasa)', category: 'Samurai', promptPhrase: 'holding wide conical woven bamboo ronin kasa hat' },

  // Other Blades & Swords
  { id: 'greatsword', name: 'Buster Greatsword', category: 'Blade', promptPhrase: 'wielding massive anime greatsword', hasSmear: true },
  { id: 'longsword', name: 'Knight Longsword', category: 'Blade', promptPhrase: 'wielding European knight longsword', hasSmear: true },
  { id: 'scimitar', name: 'Curved Scimitar', category: 'Blade', promptPhrase: 'wielding curved scimitar blade', hasSmear: true },
  { id: 'rapier', name: 'Cup-Hilt Rapier', category: 'Blade', promptPhrase: 'wielding slender dueling rapier', hasSmear: true },
  { id: 'energy_saber', name: 'Energy Saber', category: 'Blade', promptPhrase: 'wielding glowing high-frequency energy saber', hasSmear: true },
  { id: 'dagger', name: 'Tactical Knife / Tanto', category: 'Blade', promptPhrase: 'gripping combat knife', hasSmear: true },

  // Firearms
  { id: 'pistol', name: 'Handgun / Pistol', category: 'Firearm', promptPhrase: 'aiming sleek pistol' },
  { id: 'revolver', name: 'Heavy Revolver', category: 'Firearm', promptPhrase: 'aiming heavy long-barrel revolver' },
  { id: 'smg', name: 'Compact SMG', category: 'Firearm', promptPhrase: 'holding compact submachine gun' },
  { id: 'rifle', name: 'Tactical Rifle', category: 'Firearm', promptPhrase: 'holding tactical rifle' },
  { id: 'sniper_rifle', name: 'Sniper Rifle / Railgun', category: 'Firearm', promptPhrase: 'aiming long-barrel sniper rifle' },
  { id: 'shotgun', name: 'Pump Shotgun', category: 'Firearm', promptPhrase: 'holding tactical pump shotgun' },
  { id: 'raygun', name: 'Sci-Fi Energy Blaster', category: 'Firearm', promptPhrase: 'aiming sci-fi energy blaster' },

  // Tech, Phones, Scanners & Scouters
  { id: 'phone', name: 'Smartphone', category: 'Tech', promptPhrase: 'holding glowing smartphone' },
  { id: 'flip_phone', name: 'Flip Phone (Keitai)', category: 'Tech', promptPhrase: 'holding open Japanese flip phone' },
  { id: 'scanner', name: 'Handheld Energy Scanner', category: 'Tech', promptPhrase: 'holding glowing sci-fi handheld scanner' },
  { id: 'datapad', name: 'Tactical Datapad', category: 'Tech', promptPhrase: 'holding rugged tactical datapad tablet' },
  { id: 'scouter', name: 'Power-Level Scouter', category: 'Tech', promptPhrase: 'holding anime single-eye power scouter' },
  { id: 'visor', name: 'Tactical HUD Visor', category: 'Tech', promptPhrase: 'holding wrap-around cybernetic HUD visor' },
  { id: 'binoculars', name: 'Optical Binoculars', category: 'Tech', promptPhrase: 'holding tactical binoculars' },

  // Everyday & Magic
  { id: 'book', name: 'Hardcover Book / Grimoire', category: 'Everyday', promptPhrase: 'holding open book' },
  { id: 'umbrella', name: 'Anime Rain Umbrella', category: 'Everyday', promptPhrase: 'holding rain umbrella' },
  { id: 'coffee_cup', name: 'Cafe Cup', category: 'Everyday', promptPhrase: 'holding coffee cup' },
  { id: 'briefcase', name: 'Briefcase', category: 'Everyday', promptPhrase: 'carrying sleek briefcase' },
  { id: 'staff', name: 'Mage / Bo Staff', category: 'Magic', promptPhrase: 'wielding glowing crystal staff', hasSmear: true },
];

export function getPropDef(id: PropId): PropDef {
  return PROP_LIBRARY.find((p) => p.id === id) ?? PROP_LIBRARY[0];
}
