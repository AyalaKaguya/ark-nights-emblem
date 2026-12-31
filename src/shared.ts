import { HOTEL_LEVEL } from './data/levels/hotel';
import type { CircleBlocker, Navigation, Point, Rect } from './data/types';

export type { Point, CircleBlocker, Rect, Navigation };

export const PARTY_SPAWNS: Point[] = HOTEL_LEVEL.partySpawns.map(p => ({ ...p }));
export const ENEMY_SPAWNS: Point[] = HOTEL_LEVEL.encounter.enemies.map(e => ({ ...e.position }));
export const ENCOUNTER_TRIGGER: Rect = { ...HOTEL_LEVEL.encounter.trigger };
/** Prototype wet-stone cost beside the original western spring; not official terrain metadata. */
export const DIFFICULT_TERRAIN: Rect[] = HOTEL_LEVEL.difficultTerrain.map(r => ({ ...r }));

export const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.z - b.z);
export const inRect = (p: Point, r: Rect): boolean => Math.abs(p.x - r.x) <= r.width / 2 && Math.abs(p.z - r.z) <= r.depth / 2;
