import type { GraphicsSettings, Point } from '../data/types';
import { DEFAULT_GRAPHICS_SETTINGS, QUALITY_PRESETS } from '../rendering/hd2d-lens';

export const SAVE_VERSION = 2 as const;
const SAVE_KEY_PREFIX = 'twilight_spring_save_v2_slot_';
const GRAPHICS_KEY = 'twilight_spring_graphics_v1';
export const SAVE_SLOT_COUNT = 3;

export interface PartyLoadoutSave {
	id: string;
	hp: number;
	sp: number;
	equipmentIds: string[];
	inventory: Record<string, number>;
}

export interface SaveGameV2 {
	version: typeof SAVE_VERSION;
	savedAt: string;
	levelId: string;
	flags: {
		cleared: boolean;
		partyChained: boolean;
	};
	selectedUnitId: string;
	partyPositions: Record<string, Point>;
	partyLoadouts: PartyLoadoutSave[];
	graphics: GraphicsSettings;
}

export type SaveGame = SaveGameV2;

export interface SaveSlotSummary {
	slot: number;
	exists: boolean;
	savedAt?: string;
	levelId?: string;
	cleared?: boolean;
	partyChained?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPoint(value: unknown): value is Point {
	return isRecord(value) && typeof value.x === 'number' && Number.isFinite(value.x) && typeof value.z === 'number' && Number.isFinite(value.z);
}

export function sanitizeGraphicsSettings(raw: unknown): GraphicsSettings {
	const base = { ...DEFAULT_GRAPHICS_SETTINGS };
	if (!isRecord(raw)) return base;
	const preset = raw.preset;
	if (preset === 'high' || preset === 'medium' || preset === 'low' || preset === 'off') {
		Object.assign(base, QUALITY_PRESETS[preset]);
		base.preset = preset;
	}
	if (typeof raw.dofEnabled === 'boolean') base.dofEnabled = raw.dofEnabled;
	if (typeof raw.dofBlurScale === 'number' && Number.isFinite(raw.dofBlurScale)) base.dofBlurScale = Math.max(0.2, Math.min(1, raw.dofBlurScale));
	if (typeof raw.bloomEnabled === 'boolean') base.bloomEnabled = raw.bloomEnabled;
	if (typeof raw.bloomIntensity === 'number' && Number.isFinite(raw.bloomIntensity)) base.bloomIntensity = Math.max(0, Math.min(1.5, raw.bloomIntensity));
	if (typeof raw.bloomThreshold === 'number' && Number.isFinite(raw.bloomThreshold)) base.bloomThreshold = Math.max(0.2, Math.min(1.5, raw.bloomThreshold));
	if (typeof raw.fogEnabled === 'boolean') base.fogEnabled = raw.fogEnabled;
	if (typeof raw.fogDensity === 'number' && Number.isFinite(raw.fogDensity)) base.fogDensity = Math.max(0, Math.min(1, raw.fogDensity));
	if (typeof raw.vignetteEnabled === 'boolean') base.vignetteEnabled = raw.vignetteEnabled;
	if (typeof raw.vignetteStrength === 'number' && Number.isFinite(raw.vignetteStrength)) base.vignetteStrength = Math.max(0, Math.min(0.8, raw.vignetteStrength));
	if (typeof raw.shadowsEnabled === 'boolean') base.shadowsEnabled = raw.shadowsEnabled;
	if (typeof raw.exposure === 'number' && Number.isFinite(raw.exposure)) base.exposure = Math.max(0.6, Math.min(1.8, raw.exposure));
	return base;
}

export function serializeSave(data: SaveGameV2): string {
	return JSON.stringify(data, null, 2);
}

export function deserializeSave(raw: string): SaveGameV2 | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!isRecord(parsed) || parsed.version !== SAVE_VERSION) return null;
	if (typeof parsed.savedAt !== 'string' || typeof parsed.levelId !== 'string') return null;
	if (!isRecord(parsed.flags)) return null;
	if (typeof parsed.flags.cleared !== 'boolean' || typeof parsed.flags.partyChained !== 'boolean') {
		return null;
	}
	if (!isRecord(parsed.partyPositions)) return null;
	const partyPositions: Record<string, Point> = {};
	for (const [id, point] of Object.entries(parsed.partyPositions)) {
		if (!isPoint(point)) return null;
		partyPositions[id] = { x: point.x, z: point.z };
	}
	if (!Array.isArray(parsed.partyLoadouts)) return null;
	const partyLoadouts: PartyLoadoutSave[] = [];
	for (const entry of parsed.partyLoadouts) {
		if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.hp !== 'number' || typeof entry.sp !== 'number') return null;
		if (!Array.isArray(entry.equipmentIds) || !entry.equipmentIds.every(item => typeof item === 'string')) return null;
		const inventory: Record<string, number> = {};
		if (isRecord(entry.inventory)) {
			for (const [k, v] of Object.entries(entry.inventory)) {
				if (typeof v === 'number' && Number.isFinite(v) && v >= 0) inventory[k] = Math.floor(v);
			}
		}
		partyLoadouts.push({
			id: entry.id,
			hp: Math.max(0, Math.round(entry.hp)),
			sp: Math.max(0, Math.round(entry.sp)),
			equipmentIds: [...entry.equipmentIds],
			inventory,
		});
	}
	return {
		version: SAVE_VERSION,
		savedAt: parsed.savedAt,
		levelId: parsed.levelId,
		flags: {
			cleared: parsed.flags.cleared,
			partyChained: parsed.flags.partyChained,
		},
		selectedUnitId: typeof parsed.selectedUnitId === 'string' ? parsed.selectedUnitId : 'amiya',
		partyPositions,
		partyLoadouts,
		graphics: sanitizeGraphicsSettings(parsed.graphics),
	};
}

function getStorage(): Storage | null {
	try {
		return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
	} catch {
		return null;
	}
}

export function saveSlot(slot: number, data: SaveGameV2): boolean {
	const storage = getStorage();
	if (!storage || slot < 1 || slot > SAVE_SLOT_COUNT) return false;
	try {
		storage.setItem(`${SAVE_KEY_PREFIX}${slot}`, serializeSave(data));
		return true;
	} catch {
		return false;
	}
}

export function loadSlot(slot: number): SaveGameV2 | null {
	const storage = getStorage();
	if (!storage || slot < 1 || slot > SAVE_SLOT_COUNT) return null;
	try {
		const raw = storage.getItem(`${SAVE_KEY_PREFIX}${slot}`);
		return raw ? deserializeSave(raw) : null;
	} catch {
		return null;
	}
}

export function deleteSlot(slot: number): boolean {
	const storage = getStorage();
	if (!storage || slot < 1 || slot > SAVE_SLOT_COUNT) return false;
	try {
		storage.removeItem(`${SAVE_KEY_PREFIX}${slot}`);
		return true;
	} catch {
		return false;
	}
}

export function listSlots(): SaveSlotSummary[] {
	const results: SaveSlotSummary[] = [];
	for (let slot = 1; slot <= SAVE_SLOT_COUNT; slot++) {
		const data = loadSlot(slot);
		if (!data) {
			results.push({ slot, exists: false });
		} else {
			results.push({
				slot,
				exists: true,
				savedAt: data.savedAt,
				levelId: data.levelId,
				cleared: data.flags.cleared,
				partyChained: data.flags.partyChained,
			});
		}
	}
	return results;
}

export function saveGraphicsSettings(settings: GraphicsSettings): void {
	const storage = getStorage();
	if (!storage) return;
	try {
		storage.setItem(GRAPHICS_KEY, JSON.stringify(settings));
	} catch { /* Ignore quota/storage errors in restricted contexts. */ }
}

export function loadGraphicsSettings(): GraphicsSettings {
	const storage = getStorage();
	if (!storage) return { ...DEFAULT_GRAPHICS_SETTINGS };
	try {
		const raw = storage.getItem(GRAPHICS_KEY);
		if (!raw) return { ...DEFAULT_GRAPHICS_SETTINGS };
		return sanitizeGraphicsSettings(JSON.parse(raw));
	} catch {
		return { ...DEFAULT_GRAPHICS_SETTINGS };
	}
}
