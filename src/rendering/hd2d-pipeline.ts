import { Constants } from '@babylonjs/core/Engines/constants';
import { Effect } from '@babylonjs/core/Materials/effect';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector2, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { PassPostProcess } from '@babylonjs/core/PostProcesses/passPostProcess';
import { PostProcess } from '@babylonjs/core/PostProcesses/postProcess';
import type { DepthRenderer } from '@babylonjs/core/Rendering/depthRenderer';
import '@babylonjs/core/Rendering/depthRendererSceneComponent';
import type { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import type { Scene } from '@babylonjs/core/scene';
import type { GraphicsSettings } from '../data/types';
import { ACES_GLSL, DEFAULT_GRAPHICS_SETTINGS, VOGEL_DISK, dampFocus, lensForRadius } from './hd2d-lens';

const DEPTH_DECODE_GLSL = /* glsl */`
uniform vec2 uDepthValues;
uniform float uDepthPacked;
float unpackDepth255(vec4 c) {
	const vec4 bitShift = vec4(1.0 / (255.0 * 255.0 * 255.0), 1.0 / (255.0 * 255.0), 1.0 / 255.0, 1.0);
	return dot(c, bitShift);
}
float sampleLinearDepth(sampler2D depthTex, vec2 uv) {
	vec4 raw = texture2D(depthTex, uv);
	float metric = uDepthPacked > 0.5 ? unpackDepth255(raw) : raw.r;
	return max(uDepthValues.x, metric * uDepthValues.y - uDepthValues.x);
}
`;

const LENS_GLSL = /* glsl */`
uniform float uFocus;
uniform float uNearClear;
uniform float uFarClear;
uniform float uNearRange;
uniform float uFarRange;
uniform float uNearBlur;
uniform float uFarBlur;
float radiusAt(float depth) {
	float n = smoothstep(uNearClear, uNearClear + uNearRange, uFocus - depth);
	float f = smoothstep(uFarClear, uFarClear + uFarRange, depth - uFocus);
	return uNearBlur * n + uFarBlur * f;
}
float compatibleDepth(float a, float b) {
	return 1.0 - smoothstep(0.6, 2.2, abs(a - b));
}
`;

let shadersRegistered = false;
function registerShaders(): void {
	if (shadersRegistered) return;
	shadersRegistered = true;

	Effect.ShadersStore.hd2dBloomExtractFragmentShader = /* glsl */`
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform float uThreshold;
uniform float uEnabled;
${ACES_GLSL}
void main() {
	if (uEnabled < 0.5) {
		gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
		return;
	}
	vec3 col = srgbToLinear(texture2D(textureSampler, vUV).rgb);
	float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
	float knee = max(0.08, uThreshold * 0.35);
	float soft = clamp(luma - uThreshold + knee, 0.0, 2.0 * knee);
	soft = (soft * soft) / max(0.0001, 4.0 * knee);
	float contribution = max(soft, luma - uThreshold) / max(luma, 0.0001);
	gl_FragColor = vec4(col * max(0.0, contribution), 1.0);
}
`;

	Effect.ShadersStore.hd2dBloomBlurFragmentShader = /* glsl */`
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform vec2 uDirection;
uniform float uEnabled;
void main() {
	if (uEnabled < 0.5) {
		gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
		return;
	}
	vec3 sum = texture2D(textureSampler, vUV).rgb * 0.227027;
	sum += texture2D(textureSampler, vUV + uDirection * 1.384615).rgb * 0.316216;
	sum += texture2D(textureSampler, vUV - uDirection * 1.384615).rgb * 0.316216;
	sum += texture2D(textureSampler, vUV + uDirection * 3.230769).rgb * 0.070270;
	sum += texture2D(textureSampler, vUV - uDirection * 3.230769).rgb * 0.070270;
	gl_FragColor = vec4(sum, 1.0);
}
`;

	Effect.ShadersStore.hd2dDofBlurFragmentShader = /* glsl */`
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D sceneSampler;
uniform sampler2D depthSampler;
uniform vec2 uViewport;
uniform float uDofEnabled;
${DEPTH_DECODE_GLSL}
${LENS_GLSL}
void main() {
	vec4 center = texture2D(sceneSampler, vUV);
	float depth = sampleLinearDepth(depthSampler, vUV);
	if (uDofEnabled < 0.5) {
		gl_FragColor = vec4(center.rgb, clamp(depth / uDepthValues.y, 0.0, 1.0));
		return;
	}
	float radius = radiusAt(depth);
	vec3 sum = center.rgb;
	float total = 1.0;
	if (radius > 0.35) {
		vec2 stepUv = radius / max(uViewport, vec2(1.0));
		vec4 tap;
		float tapDepth;
		float w;
		${VOGEL_DISK.map(([x, y]) => `
		tap = texture2D(sceneSampler, vUV + vec2(${x}, ${y}) * stepUv);
		tapDepth = sampleLinearDepth(depthSampler, vUV + vec2(${x}, ${y}) * stepUv);
		w = compatibleDepth(depth, tapDepth);
		sum += tap.rgb * w;
		total += w;`).join('')}
	}
	gl_FragColor = vec4(sum / total, clamp(depth / uDepthValues.y, 0.0, 1.0));
}
`;

	Effect.ShadersStore.hd2dCompositeFragmentShader = /* glsl */`
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D sceneSampler;
uniform sampler2D dofSampler;
uniform sampler2D bloomSampler;
uniform sampler2D depthSampler;
uniform vec2 uBlurSize;
uniform float uPresetOff;
uniform float uDofEnabled;
uniform float uBloomEnabled;
uniform float uBloomIntensity;
uniform float uFogEnabled;
uniform float uFogDensity;
uniform float uFogStart;
uniform float uFogEnd;
uniform vec3 uFogColor;
uniform float uVignetteEnabled;
uniform float uVignetteStrength;
uniform float uExposure;
${ACES_GLSL}
${DEPTH_DECODE_GLSL}
${LENS_GLSL}
void main() {
	vec3 raw = texture2D(sceneSampler, vUV).rgb;
	if (uPresetOff > 0.5) {
		gl_FragColor = vec4(raw, 1.0);
		return;
	}
	float depth = sampleLinearDepth(depthSampler, vUV);
	vec3 color = raw;
	if (uDofEnabled > 0.5) {
		float radius = radiusAt(depth);
		if (radius > 0.35) {
			float normDepth = clamp(depth / uDepthValues.y, 0.0, 1.0);
			vec4 fast = texture2D(dofSampler, vUV);
			vec3 blurred = fast.rgb;
			if (abs(fast.a - normDepth) > 0.004) {
				vec2 pixel = vUV * uBlurSize - 0.5;
				vec2 base = floor(pixel);
				vec2 f = fract(pixel);
				vec4 s00 = texture2D(dofSampler, (base + 0.5) / uBlurSize);
				vec4 s10 = texture2D(dofSampler, (base + vec2(1.5, 0.5)) / uBlurSize);
				vec4 s01 = texture2D(dofSampler, (base + vec2(0.5, 1.5)) / uBlurSize);
				vec4 s11 = texture2D(dofSampler, (base + 1.5) / uBlurSize);
				float d00 = s00.a * uDepthValues.y;
				float d10 = s10.a * uDepthValues.y;
				float d01 = s01.a * uDepthValues.y;
				float d11 = s11.a * uDepthValues.y;
				vec4 w = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y)
					* vec4(compatibleDepth(depth, d00), compatibleDepth(depth, d10),
						compatibleDepth(depth, d01), compatibleDepth(depth, d11));
				blurred = (s00.rgb * w.x + s10.rgb * w.y + s01.rgb * w.z + s11.rgb * w.w + color * 0.0001)
					/ (w.x + w.y + w.z + w.w + 0.0001);
			}
			color = mix(color, blurred, smoothstep(0.35, 1.5, radius));
		}
	}
	vec3 linearColor = srgbToLinear(color);
	if (uBloomEnabled > 0.5 && uBloomIntensity > 0.001) {
		vec3 bloom = texture2D(bloomSampler, vUV).rgb;
		linearColor += bloom * uBloomIntensity;
	}
	if (uFogEnabled > 0.5 && uFogDensity > 0.001) {
		float fogFactor = smoothstep(uFogStart, uFogEnd, depth) * clamp(uFogDensity, 0.0, 1.0);
		linearColor = mix(linearColor, srgbToLinear(uFogColor), fogFactor);
	}
	vec3 mapped = hd2dACES(linearColor, uExposure);
	// Lift shadows gently & add warm/cool HD-2D twilight balance.
	mapped = clamp(mapped * vec3(1.02, 1.0, 0.99), 0.0, 1.0);
	if (uVignetteEnabled > 0.5 && uVignetteStrength > 0.001) {
		vec2 centered = vUV - 0.5;
		float vig = 1.0 - dot(centered, centered) * (1.65 * uVignetteStrength);
		mapped *= clamp(vig, 0.2, 1.0);
	}
	gl_FragColor = vec4(fastSRGB(mapped), 1.0);
}
`;
}

/**
 * Babylon.js HD-2D post-processing pipeline ported from ark-hd2d-threejs-prts:
 *   Pass 1: Raw full-resolution scene capture
 *   Pass 2-4: Half-res soft-knee Bloom extract + separable Gaussian H/V blur
 *   Pass 5: Half-res 12-tap Vogel disk depth-aware Bokeh gather
 *   Pass 6: Full-res bilateral DoF composite + Bloom + atmospheric dusk fog + ACES + vignette
 */
export class HD2DPipeline {
	readonly depthRenderer: DepthRenderer;
	private readonly passScene: PassPostProcess;
	private readonly bloomExtract: PostProcess;
	private readonly bloomBlurH: PostProcess;
	private readonly bloomBlurV: PostProcess;
	private readonly dofBlur: PostProcess;
	private readonly composite: PostProcess;
	private readonly halfFloat: boolean;
	private readonly fogColor = new Color3(0.20, 0.29, 0.31);
	private readonly viewPoint = new Vector3();
	private readonly viewport = new Vector2(1280, 720);
	private readonly blurSize = new Vector2(640, 360);
	private settings: GraphicsSettings = { ...DEFAULT_GRAPHICS_SETTINGS };
	private focusDepth = 24;
	private disposed = false;

	constructor(private readonly scene: Scene, private readonly camera: ArcRotateCamera, initial?: GraphicsSettings) {
		registerShaders();
		const engine = scene.getEngine();
		const caps = engine.getCaps();
		this.halfFloat = Boolean(caps.textureHalfFloatRender && caps.textureHalfFloatLinearFiltering);
		const colorType = this.halfFloat ? Constants.TEXTURETYPE_HALF_FLOAT : Constants.TEXTURETYPE_UNSIGNED_BYTE;
		const sampling = Texture.BILINEAR_SAMPLINGMODE;

		// storeNonLinearDepth=false => normalized linear [0,1] metric using camera.minZ/maxZ.
		// In Babylon left-handed view space, camera looks down +Z.
		this.depthRenderer = scene.enableDepthRenderer(camera, false, true, sampling, false);
		this.depthRenderer.useOnlyInActiveCamera = true;
		this.depthRenderer.forceDepthWriteTransparentMeshes = true;

		this.passScene = new PassPostProcess('hd2d-scene', 1.0, camera, sampling, engine, false, colorType);

		this.bloomExtract = new PostProcess(
			'hd2d-bloom-extract', 'hd2dBloomExtract',
			['uThreshold', 'uEnabled'], [],
			1.0, camera, sampling, engine, false, null, colorType,
		);
		this.bloomExtract.onApply = effect => {
			const enabled = this.settings.preset !== 'off' && this.settings.bloomEnabled;
			effect.setFloat('uThreshold', this.settings.bloomThreshold);
			effect.setFloat('uEnabled', enabled ? 1 : 0);
		};

		this.bloomBlurH = new PostProcess(
			'hd2d-bloom-h', 'hd2dBloomBlur',
			['uDirection', 'uEnabled'], [],
			0.5, camera, sampling, engine, false, null, colorType,
		);
		this.bloomBlurH.onApply = effect => {
			const enabled = this.settings.preset !== 'off' && this.settings.bloomEnabled;
			effect.setFloat('uEnabled', enabled ? 1 : 0);
			effect.setFloat2('uDirection', 1 / Math.max(1, this.bloomBlurH.width), 0);
		};

		this.bloomBlurV = new PostProcess(
			'hd2d-bloom-v', 'hd2dBloomBlur',
			['uDirection', 'uEnabled'], [],
			0.5, camera, sampling, engine, false, null, colorType,
		);
		this.bloomBlurV.onApply = effect => {
			const enabled = this.settings.preset !== 'off' && this.settings.bloomEnabled;
			effect.setFloat('uEnabled', enabled ? 1 : 0);
			effect.setFloat2('uDirection', 0, 1 / Math.max(1, this.bloomBlurV.height));
		};

		this.dofBlur = new PostProcess(
			'hd2d-dof-blur', 'hd2dDofBlur',
			['uViewport', 'uDepthValues', 'uDepthPacked', 'uFocus', 'uNearClear', 'uFarClear', 'uNearRange', 'uFarRange', 'uNearBlur', 'uFarBlur', 'uDofEnabled'],
			['sceneSampler', 'depthSampler'],
			0.5, camera, sampling, engine, false, null, colorType,
		);
		this.dofBlur.onApply = effect => {
			effect.setTextureFromPostProcessOutput('sceneSampler', this.passScene);
			effect.setTexture('depthSampler', this.depthRenderer.getDepthMap());
			effect.setFloat2('uDepthValues', this.camera.minZ, this.camera.minZ + this.camera.maxZ);
			effect.setFloat('uDepthPacked', this.depthRenderer.isPacked ? 1 : 0);
			this.viewport.set(Math.max(1, engine.getRenderWidth()), Math.max(1, engine.getRenderHeight()));
			effect.setVector2('uViewport', this.viewport);
			const lens = lensForRadius(this.camera.radius);
			effect.setFloat('uFocus', this.focusDepth);
			effect.setFloat('uNearClear', lens.nearClear);
			effect.setFloat('uFarClear', lens.farClear);
			effect.setFloat('uNearRange', lens.nearRange);
			effect.setFloat('uFarRange', lens.farRange);
			effect.setFloat('uNearBlur', lens.nearBlur);
			effect.setFloat('uFarBlur', lens.farBlur);
			const enabled = this.settings.preset !== 'off' && this.settings.dofEnabled;
			effect.setFloat('uDofEnabled', enabled ? 1 : 0);
		};

		this.composite = new PostProcess(
			'hd2d-composite', 'hd2dComposite',
			[
				'uBlurSize', 'uDepthValues', 'uDepthPacked', 'uFocus', 'uNearClear', 'uFarClear', 'uNearRange', 'uFarRange', 'uNearBlur', 'uFarBlur',
				'uPresetOff', 'uDofEnabled', 'uBloomEnabled', 'uBloomIntensity',
				'uFogEnabled', 'uFogDensity', 'uFogStart', 'uFogEnd', 'uFogColor',
				'uVignetteEnabled', 'uVignetteStrength', 'uExposure',
			],
			['sceneSampler', 'dofSampler', 'bloomSampler', 'depthSampler'],
			1.0, camera, sampling, engine, false, null, colorType,
		);
		this.composite.onApply = effect => {
			effect.setTextureFromPostProcessOutput('sceneSampler', this.passScene);
			effect.setTextureFromPostProcessOutput('dofSampler', this.dofBlur);
			effect.setTextureFromPostProcessOutput('bloomSampler', this.bloomBlurV);
			effect.setTexture('depthSampler', this.depthRenderer.getDepthMap());
			this.blurSize.set(Math.max(1, this.composite.width), Math.max(1, this.composite.height));
			effect.setVector2('uBlurSize', this.blurSize);
			effect.setFloat2('uDepthValues', this.camera.minZ, this.camera.minZ + this.camera.maxZ);
			effect.setFloat('uDepthPacked', this.depthRenderer.isPacked ? 1 : 0);
			const lens = lensForRadius(this.camera.radius);
			effect.setFloat('uFocus', this.focusDepth);
			effect.setFloat('uNearClear', lens.nearClear);
			effect.setFloat('uFarClear', lens.farClear);
			effect.setFloat('uNearRange', lens.nearRange);
			effect.setFloat('uFarRange', lens.farRange);
			effect.setFloat('uNearBlur', lens.nearBlur);
			effect.setFloat('uFarBlur', lens.farBlur);
			const isOff = this.settings.preset === 'off';
			effect.setFloat('uPresetOff', isOff ? 1 : 0);
			effect.setFloat('uDofEnabled', !isOff && this.settings.dofEnabled ? 1 : 0);
			effect.setFloat('uBloomEnabled', !isOff && this.settings.bloomEnabled ? 1 : 0);
			effect.setFloat('uBloomIntensity', this.settings.bloomIntensity);
			effect.setFloat('uFogEnabled', !isOff && this.settings.fogEnabled ? 1 : 0);
			effect.setFloat('uFogDensity', this.settings.fogDensity);
			effect.setFloat('uFogStart', Math.max(24, this.camera.radius * 1.15));
			effect.setFloat('uFogEnd', Math.max(78, this.camera.radius * 2.9));
			effect.setColor3('uFogColor', this.fogColor);
			effect.setFloat('uVignetteEnabled', !isOff && this.settings.vignetteEnabled ? 1 : 0);
			effect.setFloat('uVignetteStrength', this.settings.vignetteStrength);
			effect.setFloat('uExposure', this.settings.exposure);
		};

		if (initial) this.applySettings(initial);
	}

	getDepthRenderer(): DepthRenderer {
		return this.depthRenderer;
	}

	getSettings(): GraphicsSettings {
		return { ...this.settings };
	}

	applySettings(next: GraphicsSettings): void {
		this.settings = { ...next };
		this.depthRenderer.enabled = next.preset !== 'off' && (next.dofEnabled || next.fogEnabled);
	}

	updateFocus(focusWorldPos: Vector3, dt: number): void {
		if (this.disposed) return;
		Vector3.TransformCoordinatesToRef(focusWorldPos, this.camera.getViewMatrix(), this.viewPoint);
		// Babylon left-handed view space looks down +Z.
		const targetDepth = Math.max(this.camera.minZ, Math.min(this.camera.maxZ, Math.abs(this.viewPoint.z)));
		this.focusDepth = dampFocus(this.focusDepth, targetDepth, dt, 6);
	}

	diagnostics(): Record<string, unknown> {
		return {
			enabled: this.settings.preset !== 'off',
			preset: this.settings.preset,
			focusDepth: Number(this.focusDepth.toFixed(2)),
			dofEnabled: this.settings.dofEnabled,
			bloomEnabled: this.settings.bloomEnabled,
			fogEnabled: this.settings.fogEnabled,
			vignetteEnabled: this.settings.vignetteEnabled,
			shadowsEnabled: this.settings.shadowsEnabled,
			exposure: this.settings.exposure,
			halfFloat: this.halfFloat,
			depthPacked: this.depthRenderer.isPacked,
		};
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.composite.dispose(this.camera);
		this.dofBlur.dispose(this.camera);
		this.bloomBlurV.dispose(this.camera);
		this.bloomBlurH.dispose(this.camera);
		this.bloomExtract.dispose(this.camera);
		this.passScene.dispose(this.camera);
		this.scene.disableDepthRenderer(this.camera);
	}
}
