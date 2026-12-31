import { Constants } from '@babylonjs/core/Engines/constants';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder';
import { CreateTorus } from '@babylonjs/core/Meshes/Builders/torusBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Camera } from '@babylonjs/core/Cameras/camera';
import type { Scene } from '@babylonjs/core/scene';
import type { Point } from '../shared';

interface ActiveEffect {
	mesh: Mesh;
	material: StandardMaterial;
	age: number;
	duration: number;
	update(t: number, dt: number): void;
}

interface FloatingText {
	worldPos: Vector3;
	text: string;
	color: string;
	age: number;
	duration: number;
	kind: 'physical' | 'arts' | 'heal' | 'sp' | 'status';
}

interface AmbientMote {
	mesh: Mesh;
	origin: Vector3;
	phase: number;
	speed: number;
	drift: number;
}

function makeCanvasTexture(scene: Scene, name: string, size: number, draw: (ctx: CanvasRenderingContext2D, s: number) => void): DynamicTexture {
	const tex = new DynamicTexture(name, { width: size, height: size }, scene, false);
	tex.hasAlpha = true;
	const ctx = tex.getContext() as CanvasRenderingContext2D;
	ctx.clearRect(0, 0, size, size);
	draw(ctx, size);
	tex.update();
	return tex;
}

/**
 * Combat VFX & floating combat text overlay (textures ported from ark-hd2d-threejs-prts/src/siege/SiegeRenderer.js).
 * The 2D floating-text canvas mounts outside #ui so HUD layout/image checks stay isolated.
 */
export class VfxManager {
	private effects: ActiveEffect[] = [];
	private texts: FloatingText[] = [];
	private motes: AmbientMote[] = [];
	private glowTex: DynamicTexture;
	private slashTex: DynamicTexture;
	private castCircleTex: DynamicTexture;
	private thrustTex: DynamicTexture;
	private moteMat: StandardMaterial;
	private overlay: HTMLCanvasElement;
	private ctx: CanvasRenderingContext2D | null;
	private clock = 0;

	constructor(private scene: Scene, private heightAt: (p: Point) => number) {
		this.glowTex = makeCanvasTexture(scene, 'vfx-glow-tex', 64, (ctx, s) => {
			const g = ctx.createRadialGradient(s / 2, s / 2, 1, s / 2, s / 2, s / 2 - 1);
			g.addColorStop(0, 'rgba(255,255,255,1)');
			g.addColorStop(0.45, 'rgba(255,210,130,0.55)');
			g.addColorStop(1, 'rgba(255,140,40,0)');
			ctx.fillStyle = g;
			ctx.fillRect(0, 0, s, s);
		});

		this.slashTex = makeCanvasTexture(scene, 'vfx-slash-tex', 128, ctx => {
			ctx.translate(64, 64);
			for (let pass = 0; pass < 3; pass++) {
				ctx.beginPath();
				ctx.arc(0, 0, 54 - pass * 2, -Math.PI * 0.44, Math.PI * 0.44, false);
				ctx.arc(-8, 0, 34 + pass * 4, Math.PI * 0.4, -Math.PI * 0.4, true);
				ctx.closePath();
				ctx.fillStyle = pass === 0 ? 'rgba(255,255,255,0.28)' : pass === 1 ? 'rgba(255,255,255,0.68)' : 'rgba(255,255,255,0.98)';
				ctx.fill();
			}
		});

		this.castCircleTex = makeCanvasTexture(scene, 'vfx-cast-tex', 128, ctx => {
			ctx.translate(64, 64);
			ctx.strokeStyle = 'rgba(255,255,255,0.92)';
			ctx.lineWidth = 3;
			ctx.beginPath();
			ctx.arc(0, 0, 52, 0, Math.PI * 2);
			ctx.stroke();
			ctx.strokeStyle = 'rgba(255,255,255,0.55)';
			ctx.lineWidth = 1.6;
			ctx.beginPath();
			ctx.arc(0, 0, 42, 0, Math.PI * 2);
			ctx.stroke();
			ctx.beginPath();
			for (let i = 0; i <= 6; i++) {
				const a = (i / 6) * Math.PI * 2;
				const px = Math.cos(a) * 48, py = Math.sin(a) * 48;
				if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
			}
			ctx.stroke();
			ctx.strokeStyle = 'rgba(255,255,255,0.85)';
			ctx.lineWidth = 2;
			ctx.beginPath();
			ctx.moveTo(0, -34); ctx.lineTo(34, 0); ctx.lineTo(0, 34); ctx.lineTo(-34, 0); ctx.closePath();
			ctx.stroke();
		});

		this.thrustTex = makeCanvasTexture(scene, 'vfx-thrust-tex', 128, ctx => {
			const g = ctx.createLinearGradient(0, 64, 128, 64);
			g.addColorStop(0, 'rgba(255,255,255,0)');
			g.addColorStop(0.35, 'rgba(255,255,255,0.65)');
			g.addColorStop(0.82, 'rgba(255,255,255,1)');
			g.addColorStop(1, 'rgba(255,255,255,0)');
			ctx.fillStyle = g;
			ctx.beginPath();
			ctx.moveTo(4, 64);
			ctx.lineTo(96, 36);
			ctx.lineTo(126, 64);
			ctx.lineTo(96, 92);
			ctx.closePath();
			ctx.fill();
		});

		this.moteMat = new StandardMaterial('vfx-mote-mat', scene);
		this.moteMat.diffuseTexture = this.glowTex;
		this.moteMat.useAlphaFromDiffuseTexture = true;
		this.moteMat.emissiveColor = new Color3(1.15, 0.92, 0.56);
		this.moteMat.disableLighting = true;
		this.moteMat.disableDepthWrite = true;
		this.moteMat.alphaMode = Constants.ALPHA_ADD;
		this.moteMat.backFaceCulling = false;

		this.initAmbientMotes();

		this.overlay = document.createElement('canvas');
		this.overlay.id = 'vfxOverlay';
		this.overlay.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;';
		document.body.appendChild(this.overlay);
		this.ctx = this.overlay.getContext('2d');
		this.resize();
	}

	private initAmbientMotes(): void {
		const center = { x: 24, z: 16 };
		for (let i = 0; i < 24; i++) {
			const mesh = CreatePlane(`vfx-mote-${i}`, { size: 0.22 + (i % 3) * 0.08 }, this.scene);
			const origin = new Vector3(center.x + (Math.random() - 0.5) * 26, 0.6 + Math.random() * 2.5, center.z + (Math.random() - 0.5) * 22);
			mesh.position.copyFrom(origin);
			mesh.material = this.moteMat;
			mesh.billboardMode = 7; // BILLBOARDMODE_ALL
			mesh.isPickable = false;
			mesh.alphaIndex = 12;
			this.motes.push({ mesh, origin, phase: Math.random() * Math.PI * 2, speed: 0.12 + Math.random() * 0.18, drift: 0.4 + Math.random() * 0.7 });
		}
	}

	resize(): void {
		const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
		this.overlay.width = Math.max(1, Math.floor(window.innerWidth * dpr));
		this.overlay.height = Math.max(1, Math.floor(window.innerHeight * dpr));
	}

	private makeAdditiveMaterial(name: string, tex: DynamicTexture | null, colorHex: string, hdrBoost = 1.4): StandardMaterial {
		const mat = new StandardMaterial(name, this.scene);
		if (tex) {
			mat.diffuseTexture = tex;
			mat.useAlphaFromDiffuseTexture = true;
		}
		mat.emissiveColor = Color3.FromHexString(colorHex).scale(hdrBoost);
		mat.disableLighting = true;
		mat.disableDepthWrite = true;
		mat.backFaceCulling = false;
		mat.alphaMode = Constants.ALPHA_ADD;
		return mat;
	}

	spawnSlash(from: Point, to: Point, colorHex = '#ffd69a'): void {
		const midX = (from.x + to.x) * 0.55;
		const midZ = (from.z + to.z) * 0.55;
		const y = this.heightAt(to) + 0.55;
		const mesh = CreatePlane('vfx-slash', { size: 1.55 }, this.scene);
		const mat = this.makeAdditiveMaterial('vfx-slash-mat', this.slashTex, colorHex, 1.6);
		mesh.material = mat;
		mesh.position.set(midX, y, midZ);
		mesh.rotation.x = Math.PI * 0.38;
		mesh.rotation.y = Math.atan2(to.x - from.x, to.z - from.z);
		mesh.isPickable = false;
		mesh.alphaIndex = 14;
		this.effects.push({
			mesh,
			material: mat,
			age: 0,
			duration: 0.28,
			update: t => {
				const s = 0.75 + t * 0.75;
				mesh.scaling.set(s, s, 1);
				mat.alpha = Math.max(0, 1 - t);
			},
		});
	}

	spawnProjectile(from: Point, to: Point, colorHex = '#9ad8ff', kind: 'bolt' | 'arts' = 'bolt'): void {
		const y0 = this.heightAt(from) + 0.55;
		const y1 = this.heightAt(to) + 0.55;
		const mesh = CreatePlane(`vfx-proj-${kind}`, { width: kind === 'arts' ? 0.8 : 1.1, height: kind === 'arts' ? 0.8 : 0.42 }, this.scene);
		const mat = this.makeAdditiveMaterial('vfx-proj-mat', kind === 'arts' ? this.glowTex : this.thrustTex, colorHex, 1.75);
		mesh.material = mat;
		mesh.position.set(from.x, y0, from.z);
		mesh.billboardMode = 7;
		mesh.isPickable = false;
		mesh.alphaIndex = 15;
		this.effects.push({
			mesh,
			material: mat,
			age: 0,
			duration: 0.26,
			update: t => {
				const arc = Math.sin(t * Math.PI) * 0.35;
				mesh.position.set(from.x + (to.x - from.x) * t, y0 + (y1 - y0) * t + arc, from.z + (to.z - from.z) * t);
				mat.alpha = t > 0.85 ? (1 - t) / 0.15 : 1;
			},
		});
	}

	spawnArtsBurst(center: Point, radius: number, colorHex = '#a892ff'): void {
		const y = this.heightAt(center) + 0.14;
		const circle = CreatePlane('vfx-cast-circle', { size: radius * 1.9 }, this.scene);
		const circleMat = this.makeAdditiveMaterial('vfx-cast-mat', this.castCircleTex, colorHex, 1.65);
		circle.material = circleMat;
		circle.rotation.x = Math.PI / 2;
		circle.position.set(center.x, y, center.z);
		circle.isPickable = false;
		circle.alphaIndex = 11;
		this.effects.push({
			mesh: circle,
			material: circleMat,
			age: 0,
			duration: 0.65,
			update: t => {
				circle.rotation.y = t * 2.8;
				const s = 0.6 + t * 0.55;
				circle.scaling.set(s, s, s);
				circleMat.alpha = Math.sin(t * Math.PI);
			},
		});

		const ring = CreateTorus('vfx-burst-ring', { diameter: Math.max(1.2, radius * 1.5), thickness: 0.08, tessellation: 40 }, this.scene);
		const ringMat = this.makeAdditiveMaterial('vfx-burst-ring-mat', null, colorHex, 1.85);
		ring.material = ringMat;
		ring.position.set(center.x, y + 0.18, center.z);
		ring.isPickable = false;
		ring.alphaIndex = 13;
		this.effects.push({
			mesh: ring,
			material: ringMat,
			age: 0,
			duration: 0.48,
			update: t => {
				const s = 0.3 + t * 1.05;
				ring.scaling.set(s, 1, s);
				ringMat.alpha = Math.max(0, 1 - t);
			},
		});
	}

	spawnHealBurst(pos: Point): void {
		this.spawnRing(pos, '#7ee0a8', 1.35, 0.52);
	}

	spawnGuardAura(pos: Point): void {
		this.spawnRing(pos, '#86c8b2', 1.5, 0.6);
	}

	spawnHitSparks(pos: Point, colorHex = '#ffae66'): void {
		this.spawnRing(pos, colorHex, 1.15, 0.32);
	}

	private spawnRing(pos: Point, colorHex: string, scaleEnd: number, duration: number): void {
		const ring = CreateTorus('vfx-ring', { diameter: 1.5, thickness: 0.06, tessellation: 32 }, this.scene);
		const mat = this.makeAdditiveMaterial('vfx-ring-mat', null, colorHex, 1.55);
		ring.material = mat;
		ring.position.set(pos.x, this.heightAt(pos) + 0.28, pos.z);
		ring.isPickable = false;
		ring.alphaIndex = 13;
		this.effects.push({
			mesh: ring,
			material: mat,
			age: 0,
			duration,
			update: t => {
				const s = 0.45 + t * scaleEnd;
				ring.scaling.set(s, 1, s);
				mat.alpha = Math.max(0, 1 - t);
			},
		});
	}

	spawnFloatingText(pos: Point, text: string, kind: FloatingText['kind']): void {
		const color = kind === 'heal' ? '#7ff0b5'
			: kind === 'arts' ? '#d0b0ff'
				: kind === 'sp' ? '#7adfff'
					: kind === 'status' ? '#f3dca0'
						: '#ffca8c';
		this.texts.push({
			worldPos: new Vector3(pos.x, this.heightAt(pos) + 1.25, pos.z),
			text,
			color,
			age: 0,
			duration: kind === 'status' ? 1.1 : 0.9,
			kind,
		});
	}

	update(dt: number, camera: Camera): void {
		this.clock += dt;
		for (const mote of this.motes) {
			const t = (this.clock * mote.speed + mote.phase) % (Math.PI * 2);
			mote.mesh.position.set(
				mote.origin.x + Math.sin(t) * mote.drift,
				mote.origin.y + Math.sin(t * 1.3) * 0.45,
				mote.origin.z + Math.cos(t * 0.8) * mote.drift,
			);
			mote.mesh.visibility = 0.25 + 0.45 * (0.5 + 0.5 * Math.sin(t * 2));
		}

		for (let i = this.effects.length - 1; i >= 0; i--) {
			const fx = this.effects[i];
			fx.age += dt;
			if (fx.age >= fx.duration) {
				fx.mesh.dispose();
				fx.material.dispose();
				this.effects.splice(i, 1);
			} else {
				fx.update(fx.age / fx.duration, dt);
			}
		}

		const ctx = this.ctx;
		if (!ctx) return;
		const w = this.overlay.width;
		const h = this.overlay.height;
		ctx.clearRect(0, 0, w, h);
		if (!this.texts.length) return;

		const engine = this.scene.getEngine();
		const rw = engine.getRenderWidth();
		const rh = engine.getRenderHeight();
		const vp = camera.viewport.toGlobal(rw, rh);
		const transform = this.scene.getTransformMatrix();
		const dpr = w / Math.max(1, window.innerWidth);

		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';

		for (let i = this.texts.length - 1; i >= 0; i--) {
			const ft = this.texts[i];
			ft.age += dt;
			if (ft.age >= ft.duration) {
				this.texts.splice(i, 1);
				continue;
			}
			const t = ft.age / ft.duration;
			const rise = 0.9 * (1 - (1 - t) * (1 - t));
			const world = new Vector3(ft.worldPos.x, ft.worldPos.y + rise, ft.worldPos.z);
			const proj = Vector3.Project(world, Matrix.IdentityReadOnly, transform, vp);
			if (proj.z < 0 || proj.z > 1) continue;
			const sx = (proj.x / Math.max(1, rw)) * w;
			const sy = (proj.y / Math.max(1, rh)) * h;
			const alpha = t < 0.65 ? 1 : Math.max(0, (1 - t) / 0.35);
			const pop = t < 0.16 ? 1 + (0.16 - t) * 1.9 : 1;
			const fs = Math.round((ft.kind === 'status' ? 14 : 18) * dpr * pop);
			ctx.save();
			ctx.globalAlpha = alpha;
			ctx.font = `700 ${fs}px "Microsoft YaHei", Georgia, sans-serif`;
			ctx.lineWidth = Math.max(2, 3 * dpr);
			ctx.strokeStyle = 'rgba(10, 16, 16, 0.88)';
			ctx.strokeText(ft.text, sx, sy);
			ctx.fillStyle = ft.color;
			ctx.fillText(ft.text, sx, sy);
			ctx.restore();
		}
	}

	dispose(): void {
		for (const fx of this.effects) { fx.mesh.dispose(); fx.material.dispose(); }
		this.effects = [];
		for (const mote of this.motes) mote.mesh.dispose();
		this.motes = [];
		this.moteMat.dispose();
		this.glowTex.dispose();
		this.slashTex.dispose();
		this.castCircleTex.dispose();
		this.thrustTex.dispose();
		this.overlay.remove();
	}
}
