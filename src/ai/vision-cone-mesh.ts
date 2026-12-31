import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import type { Point } from '../data/types';
import type { WorldEnemySnapshot } from './exploration-ai';

interface ConeEntry {
	mesh: Mesh;
	material: StandardMaterial;
}

const CALM_COLOR = Color3.FromHexString('#c83b2b');
const ALERT_COLOR = Color3.FromHexString('#f59a3d');

function buildSectorMesh(name: string, radius: number, angleDeg: number, scene: Scene, segments = 18): Mesh {
	const mesh = new Mesh(name, scene);
	const positions: number[] = [0, 0, 0];
	const indices: number[] = [];
	const halfRad = ((angleDeg / 2) * Math.PI) / 180;
	for (let i = 0; i <= segments; i++) {
		const t = i / segments;
		const a = -halfRad + t * halfRad * 2;
		// Local +Z is forward; matches Math.atan2(facing.x, facing.z) around +Y.
		positions.push(Math.sin(a) * radius, 0, Math.cos(a) * radius);
		if (i > 0) indices.push(0, i, i + 1);
	}
	const vd = new VertexData();
	vd.positions = positions;
	vd.indices = indices;
	vd.applyToMesh(mesh);
	return mesh;
}

/** Lightweight translucent ground vision cones for patrolling world enemies. */
export class VisionConeOverlay {
	private cones = new Map<string, ConeEntry>();
	private visible = true;

	constructor(private scene: Scene, private heightAt: (p: Point) => number) {}

	setVisible(visible: boolean): void {
		this.visible = visible;
		for (const entry of this.cones.values()) entry.mesh.setEnabled(visible);
	}

	update(snapshots: WorldEnemySnapshot[]): void {
		const alive = new Set(snapshots.map(s => s.id));
		for (const [id, entry] of [...this.cones]) {
			if (!alive.has(id)) {
				entry.mesh.dispose();
				entry.material.dispose();
				this.cones.delete(id);
			}
		}

		for (const s of snapshots) {
			let entry = this.cones.get(s.id);
			if (!entry) {
				const material = new StandardMaterial(`vision-cone-mat-${s.id}`, this.scene);
				material.disableLighting = true;
				material.disableDepthWrite = true;
				material.backFaceCulling = false;
				material.emissiveColor = CALM_COLOR.clone();
				material.alpha = 0.16;
				const mesh = buildSectorMesh(`vision-cone-${s.id}`, s.visionRange, s.visionAngleDeg, this.scene);
				mesh.material = material;
				mesh.isPickable = false;
				mesh.alphaIndex = 1;
				entry = { mesh, material };
				this.cones.set(s.id, entry);
			}

			entry.mesh.setEnabled(this.visible);
			entry.mesh.position.set(s.position.x, this.heightAt(s.position) + 0.08, s.position.z);
			entry.mesh.rotation.y = Math.atan2(s.facing.x, s.facing.z);

			const t = Math.max(0, Math.min(1, s.awareness));
			Color3.LerpToRef(CALM_COLOR, ALERT_COLOR, t, entry.material.emissiveColor);
			entry.material.alpha = 0.15 + t * 0.28;
		}
	}

	clear(): void {
		for (const entry of this.cones.values()) {
			entry.mesh.dispose();
			entry.material.dispose();
		}
		this.cones.clear();
	}

	dispose(): void {
		this.clear();
	}
}
