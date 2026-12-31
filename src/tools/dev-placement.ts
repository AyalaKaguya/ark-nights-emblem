import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { LevelManifest, Point } from '../data/types';

export type MarkerKind = 'partySpawn' | 'enemySpawn' | 'trigger' | 'difficult';

export interface PlacementMarker {
	id: string;
	kind: MarkerKind;
	label: string;
	x: number;
	z: number;
}

const COLORS: Record<MarkerKind, string> = {
	partySpawn: '#5ee6c8',
	enemySpawn: '#ef6a58',
	trigger: '#a892ff',
	difficult: '#6ca0d8',
};

export function createInitialMarkers(level: LevelManifest): PlacementMarker[] {
	const markers: PlacementMarker[] = [];
	level.partySpawns.forEach((p, i) => {
		markers.push({ id: `party-${i}`, kind: 'partySpawn', label: `队伍出生 ${i + 1}`, x: p.x, z: p.z });
	});
	level.encounter.enemies.forEach((e, i) => {
		markers.push({ id: `enemy-${i}`, kind: 'enemySpawn', label: `敌人 ${e.id}`, x: e.position.x, z: e.position.z });
	});
	markers.push({
		id: 'trigger-0',
		kind: 'trigger',
		label: '遭遇触发区中心',
		x: level.encounter.trigger.x,
		z: level.encounter.trigger.z,
	});
	level.difficultTerrain.forEach((r, i) => {
		markers.push({ id: `diff-${i}`, kind: 'difficult', label: `困难地形 ${i + 1}`, x: r.x, z: r.z });
	});
	return markers;
}

/** Pure patch builder producing JSON ready to paste into src/data/levels/<level>.ts. */
export function buildLevelManifestPatch(level: LevelManifest, markers: PlacementMarker[]): {
	id: string;
	partySpawns: Point[];
	encounterTrigger: { x: number; z: number; width: number; depth: number };
	enemies: { id: string; operatorId: string; position: Point }[];
	difficultTerrain: { x: number; z: number; width: number; depth: number }[];
} {
	const round = (v: number) => Number(v.toFixed(4));
	const byId = new Map(markers.map(m => [m.id, m]));
	return {
		id: level.id,
		partySpawns: level.partySpawns.map((p, i) => {
			const m = byId.get(`party-${i}`);
			return { x: round(m?.x ?? p.x), z: round(m?.z ?? p.z) };
		}),
		encounterTrigger: {
			...level.encounter.trigger,
			x: round(byId.get('trigger-0')?.x ?? level.encounter.trigger.x),
			z: round(byId.get('trigger-0')?.z ?? level.encounter.trigger.z),
		},
		enemies: level.encounter.enemies.map((e, i) => {
			const m = byId.get(`enemy-${i}`);
			return { id: e.id, operatorId: e.operatorId, position: { x: round(m?.x ?? e.position.x), z: round(m?.z ?? e.position.z) } };
		}),
		difficultTerrain: level.difficultTerrain.map((r, i) => {
			const m = byId.get(`diff-${i}`);
			return { ...r, x: round(m?.x ?? r.x), z: round(m?.z ?? r.z) };
		}),
	};
}

/** DEV-only interactive 3D gizmo placement overlay on the NavMesh. */
export class DevPlacementTool {
	markers: PlacementMarker[];
	selectedId: string | null = null;
	active = false;
	private gizmos = new Map<string, { mesh: Mesh; mat: StandardMaterial }>();

	constructor(private scene: Scene, private level: LevelManifest, private heightAt: (p: Point) => number) {
		this.markers = createInitialMarkers(level);
		this.selectedId = this.markers[0]?.id ?? null;
	}

	setActive(active: boolean): void {
		this.active = active;
		if (active) this.rebuildGizmos();
		else this.clearGizmos();
	}

	select(id: string | null): void {
		this.selectedId = id;
		this.refreshColors();
	}

	moveSelectedTo(point: Point): PlacementMarker | null {
		if (!this.selectedId) return null;
		const marker = this.markers.find(m => m.id === this.selectedId);
		if (!marker) return null;
		marker.x = Number(point.x.toFixed(4));
		marker.z = Number(point.z.toFixed(4));
		const g = this.gizmos.get(marker.id);
		if (g) g.mesh.position.set(marker.x, this.heightAt(marker) + 0.55, marker.z);
		return { ...marker };
	}

	exportJson(): string {
		return JSON.stringify(buildLevelManifestPatch(this.level, this.markers), null, 2);
	}

	private rebuildGizmos(): void {
		this.clearGizmos();
		for (const marker of this.markers) {
			const mat = new StandardMaterial(`dev-marker-mat-${marker.id}`, this.scene);
			mat.disableLighting = true;
			mat.emissiveColor = Color3.FromHexString(COLORS[marker.kind]);
			mat.alpha = marker.id === this.selectedId ? 1.0 : 0.6;
			const mesh = CreateCylinder(`dev-marker-${marker.id}`, { height: 1.1, diameterTop: 0.08, diameterBottom: 0.45, tessellation: 12 }, this.scene);
			mesh.position.set(marker.x, this.heightAt(marker) + 0.55, marker.z);
			mesh.material = mat;
			mesh.isPickable = false;
			mesh.alphaIndex = 20;
			this.gizmos.set(marker.id, { mesh, mat });
		}
	}

	private refreshColors(): void {
		for (const marker of this.markers) {
			const g = this.gizmos.get(marker.id);
			if (!g) continue;
			const selected = marker.id === this.selectedId;
			g.mat.emissiveColor = selected ? Color3.FromHexString('#ffffff') : Color3.FromHexString(COLORS[marker.kind]);
			g.mat.alpha = selected ? 1.0 : 0.65;
			g.mesh.scaling.setAll(selected ? 1.25 : 1.0);
		}
	}

	private clearGizmos(): void {
		for (const g of this.gizmos.values()) {
			g.mesh.dispose();
			g.mat.dispose();
		}
		this.gizmos.clear();
	}

	dispose(): void {
		this.clearGizmos();
	}
}
