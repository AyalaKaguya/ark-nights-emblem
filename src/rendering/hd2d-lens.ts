import type { GraphicsSettings, QualityPreset } from '../data/types';

/** 12-point Vogel disk ported from ark-hd2d-threejs-prts/src/lens.js. */
export const VOGEL_DISK: readonly [number, number][] = [
	[0.2041241, 0.0], [-0.2606993, 0.2388219], [0.0399042, -0.4546878], [0.3285945, 0.4285934],
	[-0.6030114, -0.1066642], [0.5712250, -0.3633666], [-0.1910636, 0.7107470], [-0.3643790, -0.7015896],
	[0.7905567, 0.2887100], [-0.8224425, 0.3394923], [0.3964716, -0.8472368], [0.2929824, 0.9340742],
];

export interface LensParams {
	nearClear: number;
	farClear: number;
	nearRange: number;
	farRange: number;
	nearBlur: number;
	farBlur: number;
}

export const DEFAULT_LENS_PARAMS: LensParams = {
	nearClear: 4.5,
	farClear: 6.5,
	nearRange: 9.0,
	farRange: 18.0,
	nearBlur: 2.2,
	farBlur: 5.5,
};

/** GLSL ACESFilmic tone mapper + rational fast sRGB OETF (from ark-hd2d-threejs-prts/src/lens.js). */
export const ACES_GLSL = /* glsl */`
vec3 srgbToLinear(vec3 c) {
	return pow(max(c, vec3(0.0)), vec3(2.2));
}
vec3 hd2dACES(vec3 color, float exposure) {
	const mat3 inputMat = mat3(
		vec3(0.59719, 0.07600, 0.02840),
		vec3(0.35458, 0.90834, 0.13383),
		vec3(0.04823, 0.01566, 0.83777)
	);
	const mat3 outputMat = mat3(
		vec3(1.60475, -0.10208, -0.00327),
		vec3(-0.53108, 1.10813, -0.07276),
		vec3(-0.07367, -0.00605, 1.07602)
	);
	color = inputMat * (color * (exposure / 0.6));
	vec3 a = color * (color + 0.0245786) - 0.000090537;
	vec3 b = color * (0.983729 * color + 0.4329510) + 0.238081;
	return clamp(outputMat * (a / b), 0.0, 1.0);
}
vec3 fastSRGB(vec3 x) {
	vec3 s = sqrt(max(x, vec3(0.0)));
	vec3 u = sqrt(s);
	vec3 hi = (-0.0589295 + u * (0.0254304 + s * 1.1936674) + s * 1.6846965) / (1.0 + u * 1.7160628 + s * 0.1288031);
	return mix(hi, x * 12.92, vec3(lessThanEqual(x, vec3(0.0031308))));
}
`;

const smoothstep = (edge0: number, edge1: number, x: number): number => {
	const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
	return t * t * (3 - 2 * t);
};

/** Pure TypeScript mirror of the shader bokeh CoC radius (CSS pixels). */
export function computeCocRadius(depth: number, focus: number, params: LensParams = DEFAULT_LENS_PARAMS): number {
	if (!Number.isFinite(depth) || !Number.isFinite(focus)) return 0;
	const n = smoothstep(params.nearClear, params.nearClear + params.nearRange, focus - depth);
	const f = smoothstep(params.farClear, params.farClear + params.farRange, depth - focus);
	return params.nearBlur * n + params.farBlur * f;
}

/** Frame-rate independent exponential focus damping. */
export function dampFocus(current: number, target: number, dt: number, rate = 6): number {
	if (!Number.isFinite(target)) return current;
	if (!Number.isFinite(current)) return target;
	const alpha = 1 - Math.exp(-rate * Math.max(0, Math.min(dt, 0.1)));
	return current + (target - current) * alpha;
}

/** Scales DoF clear band with camera zoom so zooming out keeps the arena legible. */
export function lensForRadius(cameraRadius: number): LensParams {
	const scale = Math.max(0.65, Math.min(2.6, cameraRadius / 24));
	return {
		nearClear: DEFAULT_LENS_PARAMS.nearClear * scale,
		farClear: DEFAULT_LENS_PARAMS.farClear * scale,
		nearRange: DEFAULT_LENS_PARAMS.nearRange * scale,
		farRange: DEFAULT_LENS_PARAMS.farRange * scale,
		nearBlur: DEFAULT_LENS_PARAMS.nearBlur,
		farBlur: DEFAULT_LENS_PARAMS.farBlur,
	};
}

export const QUALITY_PRESETS: Record<QualityPreset, GraphicsSettings> = {
	high: {
		preset: 'high',
		dofEnabled: true,
		dofBlurScale: 0.5,
		bloomEnabled: true,
		bloomIntensity: 0.38,
		bloomThreshold: 0.78,
		fogEnabled: true,
		fogDensity: 0.28,
		vignetteEnabled: true,
		vignetteStrength: 0.26,
		shadowsEnabled: true,
		exposure: 1.08,
	},
	medium: {
		preset: 'medium',
		dofEnabled: true,
		dofBlurScale: 0.4,
		bloomEnabled: true,
		bloomIntensity: 0.28,
		bloomThreshold: 0.84,
		fogEnabled: true,
		fogDensity: 0.22,
		vignetteEnabled: true,
		vignetteStrength: 0.20,
		shadowsEnabled: true,
		exposure: 1.05,
	},
	low: {
		preset: 'low',
		dofEnabled: false,
		dofBlurScale: 0.35,
		bloomEnabled: true,
		bloomIntensity: 0.18,
		bloomThreshold: 0.90,
		fogEnabled: true,
		fogDensity: 0.18,
		vignetteEnabled: false,
		vignetteStrength: 0,
		shadowsEnabled: true,
		exposure: 1.02,
	},
	off: {
		preset: 'off',
		dofEnabled: false,
		dofBlurScale: 0.35,
		bloomEnabled: false,
		bloomIntensity: 0,
		bloomThreshold: 1.0,
		fogEnabled: false,
		fogDensity: 0,
		vignetteEnabled: false,
		vignetteStrength: 0,
		shadowsEnabled: false,
		exposure: 1.0,
	},
};

export const DEFAULT_GRAPHICS_SETTINGS: GraphicsSettings = { ...QUALITY_PRESETS.high };
