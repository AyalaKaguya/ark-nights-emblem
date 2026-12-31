import { BoundingInfo } from '@babylonjs/core/Culling/boundingInfo';
import { Constants } from '@babylonjs/core/Engines/constants';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector2, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder';
import { CreateTorus } from '@babylonjs/core/Meshes/Builders/torusBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Camera } from '@babylonjs/core/Cameras/camera';
import type { DepthRenderer } from '@babylonjs/core/Rendering/depthRenderer';
import type { Scene } from '@babylonjs/core/scene';
import type { Point } from '../shared';

export type ActorRole = 'amiya' | 'hoshiguma' | 'ansel' | 'melee' | 'ranged';
export type ActorAnimation = 'idle' | 'move' | 'attack' | 'skill' | 'hurt' | 'death';

// spine-webgl-3.8.js predates ES modules; its API is isolated behind this adapter.
type SpineObject = any;

interface Model {
	data: SpineObject;
	atlas: SpineObject;
	texture: Texture;
	bodyHeight: number;
	groundY: number;
	centerX: number;
	displayHeight: number;
	idle: string;
	move: string;
	action: string;
	death?: string;
	naturalWalkSpeed: number;
}

interface Actor {
	id: string;
	role: ActorRole;
	team: 'party' | 'enemy';
	mesh: Mesh;
	shadowMesh: Mesh;
	contactShadow: Mesh;
	pickPlane: Mesh;
	ring: Mesh;
	label: Mesh;
	material: ShaderMaterial;
	depthMaterial: ShaderMaterial;
	shadowMaterial: ShaderMaterial;
	labelTexture: DynamicTexture;
	labelMaterial: StandardMaterial;
	ringMaterial: StandardMaterial;
	skeleton: SpineObject;
	state: SpineObject;
	direction: Point;
	animation: ActorAnimation;
	elapsed: number;
	oneShotEnd: number;
	groundY: number;
	selected: boolean;
	hp: number;
	maxHp: number;
	statusTint: Color3 | null;
	posArr: Float32Array;
	uvArr: Float32Array;
	colArr: Float32Array;
	idxArr: Uint32Array;
	maxVerts: number;
	maxIndices: number;
	dirty: boolean;
	lastVertCount: number;
	lastIdxCount: number;
}

const BASE = import.meta.env.BASE_URL;
const QUAD_TRIANGLES = [0, 1, 2, 2, 3, 0];
const FOOT_BONE_RE = /(foot|shoe|toe|ankle|calf|shin|leg|paw)/i;
const SKIP_BONE_RE = /(hair|skirt|coat|cape|cloak|weapon|sword|gun|bow|tail|rope|ribbon|cloth|wing|muzzle|ponytail)/i;

const MODEL_FILES: Record<ActorRole, string> = {
	amiya: 'build_char_002_amiya',
	hoshiguma: 'build_char_136_hsguma',
	ansel: 'build_char_212_ansel',
	melee: 'enemy_1002_nsabr',
	ranged: 'enemy_1003_ncbow',
};
const NAMES: Record<ActorRole, string> = {
	amiya: '阿米娅',
	hoshiguma: '星熊',
	ansel: '安赛尔',
	melee: '士兵',
	ranged: '弩手',
};
const BODY_HEIGHT: Record<ActorRole, number> = {
	amiya: 2.55,
	hoshiguma: 2.8,
	ansel: 2.35,
	melee: 2.5,
	ranged: 2.3,
};

let runtimePromise: Promise<SpineObject> | undefined;

async function loadRuntime(): Promise<SpineObject> {
	if (runtimePromise) return runtimePromise;
	runtimePromise = new Promise((resolve, reject) => {
		const existing = (window as Window & { spine?: SpineObject }).spine;
		if (existing?.SkeletonBinary && existing?.SkeletonClipping) {
			resolve(existing);
			return;
		}
		const script = document.createElement('script');
		script.src = `${BASE}vendor/spine-webgl-3.8.js`;
		script.onload = () => {
			const runtime = (window as Window & { spine?: SpineObject }).spine;
			if (runtime?.SkeletonBinary && runtime?.SkeletonClipping) resolve(runtime);
			else reject(new Error('Spine 3.8 运行时加载不完整'));
		};
		script.onerror = () => reject(new Error('无法加载本地 Spine 3.8 运行时'));
		document.head.appendChild(script);
	});
	return runtimePromise;
}

async function read(url: string): Promise<Response> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`角色资源加载失败 ${response.status}: ${url}`);
	return response;
}

/** Ported from ark-hd2d-threejs-prts/src/siege/SiegeSpine.js. */
function measureNormalizedWalkSpeed(spine: SpineObject, skeletonData: SpineObject, bodyHeight: number, groundY: number, animName: string): number {
	const anim = skeletonData.findAnimation(animName);
	if (!anim || anim.duration < 0.05) return 0.6;
	const skel = new spine.Skeleton(skeletonData);
	if (skeletonData.defaultSkin) skel.setSkin(skeletonData.defaultSkin);
	skel.setSlotsToSetupPose();
	skel.updateWorldTransform();
	const normScale = 1.0 / Math.max(20, bodyHeight);
	let cands = skel.bones.filter((b: SpineObject) => b !== skel.getRootBone() && FOOT_BONE_RE.test(b.data.name) && !SKIP_BONE_RE.test(b.data.name));
	if (!cands.length) {
		cands = skel.bones.filter((b: SpineObject) => b !== skel.getRootBone() && !SKIP_BONE_RE.test(b.data.name) && (b.worldY - groundY) < bodyHeight * 0.25);
	}
	if (!cands.length) return 0.6;
	const st = new spine.AnimationState(new spine.AnimationStateData(skeletonData));
	st.setAnimation(0, anim.name, true);
	st.update(anim.duration);
	st.apply(skel);
	skel.updateWorldTransform();
	const N = 24;
	const dt = anim.duration / N;
	const xs = cands.map(() => new Float32Array(N + 1));
	const ys = cands.map(() => new Float32Array(N + 1));
	for (let i = 0; i <= N; i++) {
		if (i > 0) st.update(dt);
		st.apply(skel);
		skel.updateWorldTransform();
		for (let bi = 0; bi < cands.length; bi++) {
			xs[bi][i] = cands[bi].worldX;
			ys[bi][i] = cands[bi].worldY;
		}
	}
	let best = 0;
	for (let bi = 0; bi < cands.length; bi++) {
		const bx = xs[bi], by = ys[bi];
		let minY = Infinity, maxY = -Infinity;
		for (let i = 0; i <= N; i++) {
			if (by[i] < minY) minY = by[i];
			if (by[i] > maxY) maxY = by[i];
		}
		const yThresh = minY + Math.max(4, (maxY - minY) * 0.48);
		let stanceDist = 0, stanceTime = 0;
		for (let i = 0; i < N; i++) {
			const dx = bx[i + 1] - bx[i];
			const midY = (by[i] + by[i + 1]) * 0.5;
			if (dx < -0.05 && midY <= yThresh) {
				stanceDist += (-dx) * normScale;
				stanceTime += dt;
			}
		}
		if (stanceTime >= anim.duration * 0.14) best = Math.max(best, stanceDist / stanceTime);
	}
	return Math.max(0.35, Math.min(1.8, best || 0.6));
}

function createContactShadowTexture(scene: Scene): DynamicTexture {
	const tex = new DynamicTexture('actor-contact-shadow-tex', { width: 128, height: 128 }, scene, false);
	tex.hasAlpha = true;
	const ctx = tex.getContext() as CanvasRenderingContext2D;
	ctx.clearRect(0, 0, 128, 128);
	const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 60);
	g.addColorStop(0, 'rgba(10, 14, 16, 0.58)');
	g.addColorStop(0.55, 'rgba(10, 14, 16, 0.25)');
	g.addColorStop(1, 'rgba(10, 14, 16, 0.0)');
	ctx.fillStyle = g;
	ctx.fillRect(0, 0, 128, 128);
	tex.update();
	return tex;
}

/**
 * Direct 3D Spine 3.8 mesh renderer (zero offscreen WebGL context, unlimited actors).
 * Adapted from ark-hd2d-threejs-prts/src/siege/SiegeSpine.js with hybrid contact
 * shadow + real-time projected directional silhouette shadow (inspired by main/projected_shadow.gd).
 */
export class ActorRenderer {
	private actors = new Map<string, Actor>();
	private models = new Map<ActorRole, Model>();
	private spine!: SpineObject;
	private clipper!: SpineObject;
	private tempColor!: SpineObject;
	private tempDark!: SpineObject;
	private scratchVerts = new Float32Array(2048);
	private contactShadowTex?: DynamicTexture;
	private contactShadowMat?: StandardMaterial;
	private pickMaterial?: StandardMaterial;
	private depthRenderer?: DepthRenderer;
	private camera?: Camera;
	private sunShear = new Vector2(-0.52, -0.34);
	private shadowsEnabled = true;
	private worldScale = 1;
	private combatMode = false;
	private disposed = false;

	constructor(private scene: Scene) {}

	setDepthRenderer(depthRenderer: DepthRenderer, camera: Camera): void {
		this.depthRenderer = depthRenderer;
		this.camera = camera;
		for (const actor of this.actors.values()) {
			depthRenderer.setMaterialForRendering(actor.mesh, actor.depthMaterial);
		}
	}

	setShadowsEnabled(enabled: boolean): void {
		this.shadowsEnabled = enabled;
		for (const actor of this.actors.values()) {
			const alive = actor.hp > 0;
			actor.shadowMesh.isVisible = enabled && alive;
			actor.contactShadow.isVisible = enabled && alive;
		}
	}

	async init(onProgress?: (label: string) => void): Promise<void> {
		onProgress?.('加载 Spine 3.8 动画运行时');
		this.spine = await loadRuntime();
		this.clipper = new this.spine.SkeletonClipping();
		this.tempColor = new this.spine.Color();
		this.tempDark = new this.spine.Color(0, 0, 0, 0);

		this.contactShadowTex = createContactShadowTexture(this.scene);
		this.contactShadowMat = new StandardMaterial('actor-contact-shadow-mat', this.scene);
		this.contactShadowMat.diffuseTexture = this.contactShadowTex;
		this.contactShadowMat.useAlphaFromDiffuseTexture = true;
		this.contactShadowMat.emissiveColor = Color3.Black();
		this.contactShadowMat.disableLighting = true;
		this.contactShadowMat.disableDepthWrite = true;
		this.contactShadowMat.backFaceCulling = false;

		this.pickMaterial = new StandardMaterial('actor-pick-mat', this.scene);
		this.pickMaterial.alpha = 0;
		this.pickMaterial.disableDepthWrite = true;
		this.pickMaterial.backFaceCulling = false;

		if (import.meta.env.DEV) {
			Object.defineProperty(window, '__spineDiagnostics', {
				configurable: true,
				value: () => this.diagnostics(),
			});
		}

		await Promise.all((Object.keys(MODEL_FILES) as ActorRole[]).map(async role => {
			onProgress?.(`加载${NAMES[role]}真实 Spine 动画`);
			const name = MODEL_FILES[role];
			const folder = `${BASE}actors/${role}/`;
			const [atlasText, binary] = await Promise.all([
				read(`${folder}${name}.atlas`).then(response => response.text()),
				read(`${folder}${name}.skel`).then(response => response.arrayBuffer()),
			]);
			const tex = await new Promise<Texture>((resolve, reject) => {
				const t = new Texture(`${folder}${name}.png`, this.scene, false, false, Texture.TRILINEAR_SAMPLINGMODE);
				t.hasAlpha = true;
				t.wrapU = t.wrapV = Texture.CLAMP_ADDRESSMODE;
				t.onLoadObservable.addOnce(() => resolve(t));
				setTimeout(() => {
					if (t.isReady()) resolve(t);
					else reject(new Error(`角色纹理加载超时: ${name}.png`));
				}, 25_000);
			});
			const size = tex.getSize();
			const stubTex = {
				getImage: () => ({ width: size.width || 512, height: size.height || 512 }),
				setFilters() {},
				setWraps() {},
				dispose() {},
			};
			const atlas = new this.spine.TextureAtlas(atlasText, () => stubTex);
			const data = new this.spine.SkeletonBinary(new this.spine.AtlasAttachmentLoader(atlas))
				.readSkeletonData(new Uint8Array(binary));
			if (!data.version.startsWith('3.8')) throw new Error(`${NAMES[role]}不是 Spine 3.8 资源`);
			const choose = (...names: string[]) => names.find(n => data.findAnimation(n)) ?? data.animations[0].name;
			const idle = choose('Relax', 'Idle', 'Default');
			const move = choose('Move', 'Move_Loop', 'Run_Loop');
			const action = choose('Attack', 'Interact', 'Combat');
			const death = data.findAnimation('Die') ? 'Die' : undefined;

			const skel = new this.spine.Skeleton(data);
			if (data.defaultSkin) skel.setSkin(data.defaultSkin);
			skel.setSlotsToSetupPose();
			const st = new this.spine.AnimationState(new this.spine.AnimationStateData(data));
			st.setAnimation(0, idle, true);
			st.update(0.1);
			st.apply(skel);
			skel.updateWorldTransform();
			const offset = new this.spine.Vector2();
			const bounds = new this.spine.Vector2();
			skel.getBounds(offset, bounds, []);
			const bodyHeight = Math.max(20, bounds.y);
			const groundY = offset.y;
			const centerX = offset.x + bounds.x * 0.5;
			const naturalWalkSpeed = measureNormalizedWalkSpeed(this.spine, data, bodyHeight, groundY, move) * BODY_HEIGHT[role];

			this.models.set(role, {
				data,
				atlas,
				texture: tex,
				bodyHeight,
				groundY,
				centerX,
				displayHeight: BODY_HEIGHT[role],
				idle,
				move,
				action,
				death,
				naturalWalkSpeed,
			});
		}));
		onProgress?.('五种角色的真实 Spine 3D 网格已就绪');
	}

	private createActorMaterials(id: string, model: Model): {
		material: ShaderMaterial;
		depthMaterial: ShaderMaterial;
		shadowMaterial: ShaderMaterial;
	} {
		const material = new ShaderMaterial(`spine-mesh-mat-${id}`, this.scene, {
			vertexSource: /* glsl */`
precision highp float;
attribute vec3 position;
attribute vec2 uv;
attribute vec4 color;
uniform mat4 worldViewProjection;
varying vec2 vUV;
varying vec4 vColor;
void main() {
	vUV = uv;
	vColor = color;
	gl_Position = worldViewProjection * vec4(position, 1.0);
}`,
			fragmentSource: /* glsl */`
precision highp float;
varying vec2 vUV;
varying vec4 vColor;
uniform sampler2D uMap;
uniform vec3 uTint;
uniform float uFlash;
uniform float uAlpha;
void main() {
	vec4 tex = texture2D(uMap, vUV);
	float slotAlpha = abs(vColor.a);
	float a = tex.a * slotAlpha * uAlpha;
	if (a < 0.02) discard;
	// Ark-Models Spine PNGs use premultiplied RGB: multiply tint & slot color directly.
	vec3 rgb = tex.rgb * vColor.rgb * slotAlpha * uAlpha * uTint;
	rgb = mix(rgb, vec3(1.5, 1.38, 1.25) * a, uFlash);
	// Negative signed alpha encodes Additive Spine blend mode in one draw call.
	gl_FragColor = vec4(rgb, vColor.a < 0.0 ? 0.0 : a);
}`,
		}, {
			attributes: ['position', 'uv', 'color'],
			uniforms: ['worldViewProjection', 'uTint', 'uFlash', 'uAlpha'],
			samplers: ['uMap'],
			needAlphaBlending: true,
		});
		material.setTexture('uMap', model.texture);
		material.setColor3('uTint', Color3.White());
		material.setFloat('uFlash', 0);
		material.setFloat('uAlpha', 1);
		material.backFaceCulling = false;
		material.alphaMode = Constants.ALPHA_PREMULTIPLIED;
		material.forceDepthWrite = false;

		const depthMaterial = new ShaderMaterial(`spine-depth-mat-${id}`, this.scene, {
			vertexSource: /* glsl */`
precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 worldViewProjection;
uniform vec2 depthValues;
varying vec2 vUV;
varying float vDepthMetric;
void main() {
	vUV = uv;
	gl_Position = worldViewProjection * vec4(position, 1.0);
	vDepthMetric = (gl_Position.z + depthValues.x) / depthValues.y;
}`,
			fragmentSource: /* glsl */`
precision highp float;
varying vec2 vUV;
varying float vDepthMetric;
uniform sampler2D uMap;
uniform float uAlpha;
uniform float uPacked;
vec4 pack255(float depth) {
	const vec4 bit_shift = vec4(255.0 * 255.0 * 255.0, 255.0 * 255.0, 255.0, 1.0);
	const vec4 bit_mask = vec4(0.0, 1.0 / 255.0, 1.0 / 255.0, 1.0 / 255.0);
	vec4 res = fract(depth * bit_shift);
	res -= res.xxyz * bit_mask;
	return res;
}
void main() {
	if (texture2D(uMap, vUV).a * uAlpha < 0.35) discard;
	gl_FragColor = uPacked > 0.5 ? pack255(vDepthMetric) : vec4(vDepthMetric, 0.0, 0.0, 1.0);
}`,
		}, {
			attributes: ['position', 'uv'],
			uniforms: ['worldViewProjection', 'depthValues', 'uAlpha', 'uPacked'],
			samplers: ['uMap'],
			needAlphaBlending: false,
			needAlphaTesting: true,
		});
		depthMaterial.setTexture('uMap', model.texture);
		depthMaterial.setFloat('uAlpha', 1);
		depthMaterial.setFloat('uPacked', 0);
		depthMaterial.backFaceCulling = false;
		depthMaterial.onBindObservable.add(() => {
			if (!this.camera) return;
			const minZ = this.camera.minZ;
			const maxZ = this.camera.maxZ;
			depthMaterial.setVector2('depthValues', new Vector2(minZ, minZ + maxZ));
			depthMaterial.setFloat('uPacked', this.depthRenderer?.isPacked ? 1 : 0);
		});

		const shadowMaterial = new ShaderMaterial(`spine-shadow-mat-${id}`, this.scene, {
			vertexSource: /* glsl */`
precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 world;
uniform mat4 viewProjection;
uniform float uGroundY;
uniform vec2 uSunShear;
varying vec2 vUV;
void main() {
	vUV = uv;
	vec4 wp = world * vec4(position, 1.0);
	float h = max(0.0, wp.y - uGroundY);
	wp.xz += uSunShear * h;
	wp.y = uGroundY + 0.032;
	gl_Position = viewProjection * wp;
}`,
			fragmentSource: /* glsl */`
precision highp float;
varying vec2 vUV;
uniform sampler2D uMap;
uniform float uAlpha;
void main() {
	float a = texture2D(uMap, vUV).a * uAlpha;
	if (a < 0.25) discard;
	gl_FragColor = vec4(0.04, 0.06, 0.08, 0.28 * min(1.0, a * 1.4));
}`,
		}, {
			attributes: ['position', 'uv'],
			uniforms: ['world', 'viewProjection', 'uGroundY', 'uSunShear', 'uAlpha'],
			samplers: ['uMap'],
			needAlphaBlending: true,
		});
		shadowMaterial.setTexture('uMap', model.texture);
		shadowMaterial.setFloat('uGroundY', 0);
		shadowMaterial.setVector2('uSunShear', this.sunShear);
		shadowMaterial.setFloat('uAlpha', 1);
		shadowMaterial.backFaceCulling = false;
		shadowMaterial.disableDepthWrite = true;

		return { material, depthMaterial, shadowMaterial };
	}

	private initActorBounds(mesh: Mesh, height: number): void {
		const bounds = new BoundingInfo(new Vector3(-1.5, -0.2, -1.5), new Vector3(1.5, height * 1.35, 1.5));
		mesh.setBoundingInfo(bounds);
		if (mesh.subMeshes[0]) mesh.subMeshes[0].setBoundingInfo(mesh.getBoundingInfo());
	}

	add(id: string, role: ActorRole, position: Point, team: 'party' | 'enemy'): void {
		this.remove(id);
		const model = this.models.get(role);
		if (!model) throw new Error('ActorRenderer.init() 必须先完成');

		const maxVerts = 512;
		const maxIndices = 1536;
		const posArr = new Float32Array(maxVerts * 3);
		const uvArr = new Float32Array(maxVerts * 2);
		const colArr = new Float32Array(maxVerts * 4);
		const idxArr = new Uint32Array(maxIndices);

		const { material, depthMaterial, shadowMaterial } = this.createActorMaterials(id, model);

		const mesh = new Mesh(`actor-${id}`, this.scene);
		mesh.position.set(position.x, 0, position.z);
		mesh.material = material;
		mesh.isPickable = false;
		mesh.alwaysSelectAsActiveMesh = true;
		mesh.alphaIndex = team === 'party' ? 4 : 5;
		mesh.setVerticesData(VertexBuffer.PositionKind, posArr, true, 3);
		mesh.setVerticesData(VertexBuffer.UVKind, uvArr, true, 2);
		mesh.setVerticesData(VertexBuffer.ColorKind, colArr, true, 4);
		mesh.setIndices(idxArr, maxVerts, true);
		this.initActorBounds(mesh, model.displayHeight);
		mesh.subMeshes[0].indexCount = 0;

		const shadowMesh = new Mesh(`actor-silhouette-${id}`, this.scene);
		shadowMesh.position.set(position.x, 0, position.z);
		shadowMesh.material = shadowMaterial;
		shadowMesh.isPickable = false;
		shadowMesh.alwaysSelectAsActiveMesh = true;
		shadowMesh.alphaIndex = 1;
		shadowMesh.isVisible = this.shadowsEnabled;
		shadowMesh.setVerticesData(VertexBuffer.PositionKind, posArr, true, 3);
		shadowMesh.setVerticesData(VertexBuffer.UVKind, uvArr, true, 2);
		shadowMesh.setIndices(idxArr, maxVerts, true);
		this.initActorBounds(shadowMesh, model.displayHeight);
		shadowMesh.subMeshes[0].indexCount = 0;

		const contactShadow = CreatePlane(`actor-contact-${id}`, { width: role === 'hoshiguma' ? 1.8 : 1.45, height: role === 'hoshiguma' ? 1.25 : 1.0 }, this.scene);
		contactShadow.rotation.x = Math.PI / 2;
		contactShadow.position.set(position.x, 0.025, position.z);
		contactShadow.material = this.contactShadowMat!;
		contactShadow.isPickable = false;
		contactShadow.alphaIndex = 0;
		contactShadow.isVisible = this.shadowsEnabled;

		const pickPlane = CreatePlane(`actor-pick-${id}`, { width: model.displayHeight * 0.72, height: model.displayHeight * 1.05, sideOrientation: Mesh.DOUBLESIDE }, this.scene);
		pickPlane.position.set(position.x, model.displayHeight * 0.5, position.z);
		pickPlane.material = this.pickMaterial!;
		pickPlane.isPickable = true;
		pickPlane.metadata = { actorId: id };

		const ringMaterial = new StandardMaterial(`actor-ring-${id}`, this.scene);
		ringMaterial.disableLighting = true;
		ringMaterial.disableDepthWrite = true;
		ringMaterial.emissiveColor = team === 'party' ? new Color3(0.27, 0.83, 0.78) : new Color3(0.96, 0.36, 0.26);
		ringMaterial.alpha = 0.8;
		const ring = CreateTorus(`actor-foot-ring-${id}`, { diameter: role === 'hoshiguma' ? 1.55 : 1.25, thickness: 0.045, tessellation: 32 }, this.scene);
		ring.position.set(position.x, 0.06, position.z);
		ring.material = ringMaterial;
		ring.isPickable = true;
		ring.metadata = { actorId: id };
		ring.visibility = 0.45;

		const labelTexture = new DynamicTexture(`actor-label-${id}`, { width: 256, height: 64 }, this.scene, false);
		labelTexture.hasAlpha = true;
		const labelMaterial = new StandardMaterial(`actor-label-material-${id}`, this.scene);
		labelMaterial.diffuseTexture = labelTexture;
		labelMaterial.useAlphaFromDiffuseTexture = true;
		labelMaterial.emissiveColor = Color3.White();
		labelMaterial.disableLighting = true;
		labelMaterial.disableDepthWrite = true;
		labelMaterial.backFaceCulling = false;
		const label = CreatePlane(`actor-label-plane-${id}`, { width: 1.65, height: 0.14 }, this.scene);
		label.position.set(position.x, model.displayHeight + 0.35, position.z);
		label.material = labelMaterial;
		label.billboardMode = Mesh.BILLBOARDMODE_ALL;
		label.isPickable = false;

		const skeleton = new this.spine.Skeleton(model.data);
		if (model.data.defaultSkin) skeleton.setSkin(model.data.defaultSkin);
		skeleton.setSlotsToSetupPose();
		const animationData = new this.spine.AnimationStateData(model.data);
		animationData.defaultMix = 0.13;
		const state = new this.spine.AnimationState(animationData);
		state.setAnimation(0, model.idle, true);
		state.update(Math.random() * 0.6);
		state.apply(skeleton);
		skeleton.updateWorldTransform();

		if (this.depthRenderer) {
			this.depthRenderer.setMaterialForRendering(mesh, depthMaterial);
		}

		const actor: Actor = {
			id,
			role,
			team,
			mesh,
			shadowMesh,
			contactShadow,
			pickPlane,
			ring,
			label,
			material,
			depthMaterial,
			shadowMaterial,
			labelTexture,
			labelMaterial,
			ringMaterial,
			skeleton,
			state,
			direction: { x: 1, z: 0 },
			animation: 'idle',
			elapsed: 0,
			oneShotEnd: 0,
			groundY: 0,
			selected: false,
			hp: 1,
			maxHp: 1,
			statusTint: null,
			posArr,
			uvArr,
			colArr,
			idxArr,
			maxVerts,
			maxIndices,
			dirty: true,
			lastVertCount: 0,
			lastIdxCount: 0,
		};
		this.actors.set(id, actor);
		this.applyWorldScale(actor);
		this.buildActorMesh(actor, model);
		this.setHp(id, 1, 1);
	}

	private ensureCapacity(actor: Actor, needVerts: number, needIndices: number): void {
		if (needVerts <= actor.maxVerts && needIndices <= actor.maxIndices) return;
		while (actor.maxVerts < needVerts) actor.maxVerts *= 2;
		while (actor.maxIndices < needIndices) actor.maxIndices *= 2;
		const nextPos = new Float32Array(actor.maxVerts * 3);
		const nextUv = new Float32Array(actor.maxVerts * 2);
		const nextCol = new Float32Array(actor.maxVerts * 4);
		const nextIdx = new Uint32Array(actor.maxIndices);
		nextPos.set(actor.posArr);
		nextUv.set(actor.uvArr);
		nextCol.set(actor.colArr);
		nextIdx.set(actor.idxArr);
		actor.posArr = nextPos;
		actor.uvArr = nextUv;
		actor.colArr = nextCol;
		actor.idxArr = nextIdx;
		actor.mesh.setVerticesData(VertexBuffer.PositionKind, nextPos, true, 3);
		actor.mesh.setVerticesData(VertexBuffer.UVKind, nextUv, true, 2);
		actor.mesh.setVerticesData(VertexBuffer.ColorKind, nextCol, true, 4);
		actor.mesh.setIndices(nextIdx, actor.maxVerts, true);
		if (actor.mesh.subMeshes[0]) actor.mesh.subMeshes[0].setBoundingInfo(actor.mesh.getBoundingInfo());
		actor.shadowMesh.setVerticesData(VertexBuffer.PositionKind, nextPos, true, 3);
		actor.shadowMesh.setVerticesData(VertexBuffer.UVKind, nextUv, true, 2);
		actor.shadowMesh.setIndices(nextIdx, actor.maxVerts, true);
		if (actor.shadowMesh.subMeshes[0]) actor.shadowMesh.subMeshes[0].setBoundingInfo(actor.shadowMesh.getBoundingInfo());
	}

	private buildActorMesh(actor: Actor, model: Model): void {
		const spine = this.spine;
		const { skeleton } = actor;
		const scale = model.displayHeight / model.bodyHeight;
		const { groundY, centerX } = model;
		const drawOrder = skeleton.drawOrder;
		const skelColor = skeleton.color;
		const clipper = this.clipper;
		const finalColor = this.tempColor;
		const darkColor = this.tempDark;

		let vCount = 0;
		let iCount = 0;

		for (let i = 0, n = drawOrder.length; i < n; i++) {
			const slot = drawOrder[i];
			if (!slot.bone.active) { clipper.clipEndWithSlot(slot); continue; }
			const attachment = slot.getAttachment();
			if (!attachment) { clipper.clipEndWithSlot(slot); continue; }
			if (attachment instanceof spine.ClippingAttachment) {
				clipper.clipStart(slot, attachment);
				continue;
			}

			let numVerts = 0;
			let triangles: number[] | null = null;
			let uvs: number[] | null = null;
			let attColor: SpineObject = null;

			if (attachment instanceof spine.RegionAttachment) {
				numVerts = 4;
				attachment.computeWorldVertices(slot.bone, this.scratchVerts, 0, 2);
				triangles = QUAD_TRIANGLES;
				uvs = attachment.uvs;
				attColor = attachment.color;
			} else if (attachment instanceof spine.MeshAttachment) {
				const wLen = attachment.worldVerticesLength;
				numVerts = wLen >> 1;
				if (wLen > this.scratchVerts.length) this.scratchVerts = new Float32Array(wLen * 2);
				attachment.computeWorldVertices(slot, 0, wLen, this.scratchVerts, 0, 2);
				triangles = attachment.triangles;
				uvs = attachment.uvs;
				attColor = attachment.color;
			} else {
				clipper.clipEndWithSlot(slot);
				continue;
			}

			const slotColor = slot.color;
			finalColor.r = skelColor.r * slotColor.r * attColor.r;
			finalColor.g = skelColor.g * slotColor.g * attColor.g;
			finalColor.b = skelColor.b * slotColor.b * attColor.b;
			finalColor.a = skelColor.a * slotColor.a * attColor.a;
			if (finalColor.a <= 0.004 || !triangles || !uvs) { clipper.clipEndWithSlot(slot); continue; }

			const isAdditive = slot.data.blendMode === spine.BlendMode.Additive;

			if (clipper.isClipping()) {
				clipper.clipTriangles(this.scratchVerts, numVerts * 2, triangles, triangles.length, uvs, finalColor, darkColor, false);
				const cVerts = clipper.clippedVertices;
				const cTris = clipper.clippedTriangles;
				const addV = cVerts.length / 8;
				const addI = cTris.length;
				if (addV > 0 && addI > 0) {
					this.ensureCapacity(actor, vCount + addV, iCount + addI);
					const pos = actor.posArr, uv = actor.uvArr, col = actor.colArr, idx = actor.idxArr;
					for (let v = 0; v < addV; v++) {
						const sv = v * 8, vi = vCount + v;
						pos[vi * 3] = (cVerts[sv] - centerX) * scale;
						pos[vi * 3 + 1] = (cVerts[sv + 1] - groundY) * scale;
						pos[vi * 3 + 2] = 0;
						col[vi * 4] = cVerts[sv + 2];
						col[vi * 4 + 1] = cVerts[sv + 3];
						col[vi * 4 + 2] = cVerts[sv + 4];
						col[vi * 4 + 3] = isAdditive ? -cVerts[sv + 5] : cVerts[sv + 5];
						uv[vi * 2] = cVerts[sv + 6];
						uv[vi * 2 + 1] = cVerts[sv + 7];
					}
					for (let t = 0; t < addI; t++) idx[iCount + t] = vCount + cTris[t];
					vCount += addV;
					iCount += addI;
				}
			} else {
				const addI = triangles.length;
				this.ensureCapacity(actor, vCount + numVerts, iCount + addI);
				const pos = actor.posArr, uv = actor.uvArr, col = actor.colArr, idx = actor.idxArr;
				const sr = finalColor.r, sg = finalColor.g, sb = finalColor.b;
				const sa = isAdditive ? -finalColor.a : finalColor.a;
				const sv = this.scratchVerts;
				for (let v = 0; v < numVerts; v++) {
					const vi = vCount + v;
					pos[vi * 3] = (sv[v * 2] - centerX) * scale;
					pos[vi * 3 + 1] = (sv[v * 2 + 1] - groundY) * scale;
					pos[vi * 3 + 2] = 0;
					uv[vi * 2] = uvs[v * 2];
					uv[vi * 2 + 1] = uvs[v * 2 + 1];
					col[vi * 4] = sr;
					col[vi * 4 + 1] = sg;
					col[vi * 4 + 2] = sb;
					col[vi * 4 + 3] = sa;
				}
				for (let t = 0; t < addI; t++) idx[iCount + t] = vCount + triangles[t];
				vCount += numVerts;
				iCount += addI;
			}
			clipper.clipEndWithSlot(slot);
		}
		clipper.clipEnd();

		actor.mesh.updateVerticesData(VertexBuffer.PositionKind, actor.posArr, false, false);
		actor.mesh.updateVerticesData(VertexBuffer.UVKind, actor.uvArr, false, false);
		actor.mesh.updateVerticesData(VertexBuffer.ColorKind, actor.colArr, false, false);
		actor.mesh.updateIndices(actor.idxArr);
		actor.mesh.subMeshes[0].verticesCount = vCount;
		actor.mesh.subMeshes[0].indexCount = iCount;

		actor.shadowMesh.updateVerticesData(VertexBuffer.PositionKind, actor.posArr, false, false);
		actor.shadowMesh.updateVerticesData(VertexBuffer.UVKind, actor.uvArr, false, false);
		actor.shadowMesh.updateIndices(actor.idxArr);
		actor.shadowMesh.subMeshes[0].verticesCount = vCount;
		actor.shadowMesh.subMeshes[0].indexCount = iCount;

		actor.lastVertCount = vCount;
		actor.lastIdxCount = iCount;
	}

	setPosition(id: string, position: Point): void {
		const actor = this.actors.get(id);
		if (!actor) return;
		for (const mesh of [actor.mesh, actor.shadowMesh, actor.contactShadow, actor.pickPlane, actor.ring, actor.label]) {
			mesh.position.x = position.x;
			mesh.position.z = position.z;
		}
	}

	getPosition(id: string): Point {
		const mesh = this.actors.get(id)?.mesh;
		return mesh ? { x: mesh.position.x, z: mesh.position.z } : { x: 0, z: 0 };
	}

	setWorldScale(scale: number): void {
		if (!Number.isFinite(scale) || scale <= 0) throw new Error('Actor world scale must be positive and finite');
		this.worldScale = scale;
		for (const actor of this.actors.values()) this.applyWorldScale(actor);
	}

	setGroundHeight(id: string, y: number): void {
		const actor = this.actors.get(id);
		if (!actor || !Number.isFinite(y)) return;
		actor.groundY = y;
		actor.shadowMaterial.setFloat('uGroundY', y);
		this.applyWorldScale(actor);
	}

	private applyWorldScale(actor: Actor): void {
		const scale = this.worldScale;
		const model = this.models.get(actor.role)!;
		const signX = actor.mesh.scaling.x < 0 ? -1 : 1;
		actor.mesh.scaling.set(signX * scale, scale, scale);
		actor.mesh.position.y = actor.groundY + 0.02;
		actor.shadowMesh.scaling.set(signX * scale, scale, scale);
		actor.shadowMesh.position.y = actor.groundY;
		actor.contactShadow.scaling.setAll(scale);
		actor.contactShadow.position.y = actor.groundY + 0.025;
		actor.pickPlane.scaling.setAll(scale);
		actor.pickPlane.position.y = actor.groundY + model.displayHeight * 0.5 * scale;
		actor.ring.scaling.setAll(scale);
		actor.ring.position.y = actor.groundY + 0.06 * scale;
		actor.label.scaling.setAll(scale);
		actor.label.position.y = actor.groundY + (model.displayHeight + 0.35) * scale;
	}

	setAnimation(id: string, animation: ActorAnimation): void {
		const actor = this.actors.get(id);
		if (!actor || actor.animation === animation) return;
		const model = this.models.get(actor.role)!;
		actor.animation = animation;
		actor.elapsed = 0;
		actor.oneShotEnd = 0;
		const name = animation === 'move' ? model.move
			: animation === 'attack' || animation === 'skill' ? model.action
				: animation === 'death' ? model.death ?? model.idle
					: model.idle;
		const loop = animation === 'idle' || animation === 'move' || animation === 'hurt';
		const entry = actor.state.setAnimation(0, name, loop);
		if (animation === 'move') {
			entry.timeScale = Math.max(0.65, Math.min(2.2, 5.2 / Math.max(0.8, model.naturalWalkSpeed * this.worldScale * 2.5)));
		} else {
			entry.timeScale = 1.0;
		}
		if (!loop && animation !== 'death') actor.oneShotEnd = entry.animation.duration;
		actor.dirty = true;
	}

	setFacing(id: string, direction: Point): void {
		const actor = this.actors.get(id);
		if (actor && Math.hypot(direction.x, direction.z) > 0.001) actor.direction = { ...direction };
	}

	setStatusTint(id: string, hexColor: string | null): void {
		const actor = this.actors.get(id);
		if (!actor) return;
		actor.statusTint = hexColor ? Color3.FromHexString(hexColor) : null;
	}

	setSelected(id: string, selected: boolean): void {
		const actor = this.actors.get(id);
		if (!actor) return;
		actor.selected = selected;
		actor.ring.visibility = actor.hp > 0 ? (selected ? 1 : 0.35) : 0.12;
		this.updateBarVisibility(actor);
	}

	setCombatMode(enabled: boolean): void {
		this.combatMode = enabled;
		for (const actor of this.actors.values()) this.updateBarVisibility(actor);
	}

	getActorCount(): number {
		return this.actors.size;
	}

	private updateBarVisibility(actor: Actor): void {
		actor.label.isVisible = actor.hp > 0 && (actor.selected || actor.hp < actor.maxHp || this.combatMode && actor.team === 'enemy');
	}

	setHp(id: string, hp: number, maxHp: number): void {
		const actor = this.actors.get(id);
		if (!actor) return;
		actor.hp = Math.max(0, hp);
		actor.maxHp = maxHp;
		const context = actor.labelTexture.getContext() as CanvasRenderingContext2D;
		context.clearRect(0, 0, 256, 64);
		context.fillStyle = '#0a1816ed';
		context.fillRect(2, 8, 252, 48);
		context.fillStyle = '#88764c';
		context.fillRect(3, 9, 250, 46);
		context.fillStyle = '#172e28';
		context.fillRect(7, 15, 242, 34);
		context.fillStyle = actor.team === 'party' ? '#88ac85' : '#a84935';
		context.fillRect(7, 15, 242 * Math.max(0, Math.min(1, hp / Math.max(1, maxHp))), 34);
		context.fillStyle = '#d4c39144';
		context.fillRect(7, 15, 242 * Math.max(0, Math.min(1, hp / Math.max(1, maxHp))), 5);
		actor.labelTexture.update();
		const alive = hp > 0;
		actor.ring.visibility = alive ? (actor.selected ? 1 : 0.35) : 0.12;
		actor.pickPlane.isPickable = alive;
		actor.shadowMesh.isVisible = this.shadowsEnabled && alive;
		actor.contactShadow.isVisible = this.shadowsEnabled && alive;
		this.updateBarVisibility(actor);
	}

	remove(id: string): void {
		const actor = this.actors.get(id);
		if (!actor) return;
		for (const mesh of [actor.mesh, actor.shadowMesh, actor.contactShadow, actor.pickPlane, actor.ring, actor.label]) {
			mesh.dispose();
		}
		actor.material.dispose();
		actor.depthMaterial.dispose();
		actor.shadowMaterial.dispose();
		actor.ringMaterial.dispose();
		actor.labelMaterial.dispose();
		actor.labelTexture.dispose();
		this.actors.delete(id);
	}

	update(dt: number, camera: Camera): void {
		if (this.disposed || !this.spine) return;
		const delta = Math.min(Math.max(dt, 0), 0.1);
		for (const [id, actor] of this.actors) {
			actor.elapsed += delta;
			actor.state.update(delta);
			if (actor.oneShotEnd > 0 && actor.elapsed >= actor.oneShotEnd) {
				this.setAnimation(id, 'idle');
			}
			const model = this.models.get(actor.role)!;
			const rotY = Math.atan2(camera.position.x - actor.mesh.position.x, camera.position.z - actor.mesh.position.z) + Math.PI;
			actor.mesh.rotation.y = rotY;
			actor.shadowMesh.rotation.y = rotY;
			actor.pickPlane.rotation.y = rotY;

			const dx = camera.position.x - actor.mesh.position.x;
			const dz = camera.position.z - actor.mesh.position.z;
			const screenRight = actor.direction.x * dz - actor.direction.z * dx;
			const signX = screenRight < 0 ? -1 : 1;
			const skillPulse = actor.animation === 'skill' ? 1 + Math.sin(Math.min(1, actor.elapsed / 0.55) * Math.PI) * 0.08 : 1;
			actor.mesh.scaling.set(signX * this.worldScale, this.worldScale * skillPulse, this.worldScale);
			actor.shadowMesh.scaling.set(signX * this.worldScale, this.worldScale * skillPulse, this.worldScale);

			const hurtFlash = actor.animation === 'hurt' ? Math.max(0, 1 - actor.elapsed * 4.2) : 0;
			const alpha = actor.animation === 'death' ? Math.max(0.24, 1 - actor.elapsed * 0.55) : 1;
			actor.material.setFloat('uFlash', hurtFlash * 0.72);
			actor.material.setFloat('uAlpha', alpha);
			actor.depthMaterial.setFloat('uAlpha', alpha);
			actor.shadowMaterial.setFloat('uAlpha', alpha);
			actor.material.setColor3('uTint', actor.statusTint ?? Color3.White());

			if (delta > 0 || actor.dirty) {
				actor.state.apply(actor.skeleton);
				actor.skeleton.updateWorldTransform();
				this.buildActorMesh(actor, model);
				actor.dirty = false;
			}
		}
	}

	diagnostics(): Record<string, unknown> {
		const gl = (this.scene.getEngine() as unknown as { _gl?: WebGLRenderingContext })._gl;
		return {
			renderer: 'direct-mesh',
			actorCount: this.actors.size,
			unlimited: true,
			shadowsEnabled: this.shadowsEnabled,
			glError: gl ? gl.getError() : 0,
			actors: [...this.actors.values()].map(actor => ({
				id: actor.id,
				role: actor.role,
				animation: actor.animation,
				clip: actor.state.getCurrent(0)?.animation.name,
				verts: actor.lastVertCount,
				indices: actor.lastIdxCount,
			})),
		};
	}

	dispose(): void {
		this.disposed = true;
		for (const id of [...this.actors.keys()]) this.remove(id);
		this.contactShadowMat?.dispose();
		this.contactShadowTex?.dispose();
		this.pickMaterial?.dispose();
		for (const model of this.models.values()) {
			model.texture.dispose();
			model.atlas.dispose();
		}
		this.models.clear();
	}
}
