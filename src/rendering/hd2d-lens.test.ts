import { describe, expect, it } from 'vitest';
import { computeCocRadius, dampFocus, lensForRadius, QUALITY_PRESETS, VOGEL_DISK } from './hd2d-lens';

describe('HD-2D lens math', () => {
	it('provides a normalized 12-tap Vogel disk', () => {
		expect(VOGEL_DISK).toHaveLength(12);
		for (const [x, y] of VOGEL_DISK) {
			expect(Math.hypot(x, y)).toBeGreaterThan(0.1);
			expect(Math.hypot(x, y)).toBeLessThanOrEqual(1.0);
		}
	});

	it('keeps focus band razor-sharp and smoothly blurs near and far planes', () => {
		const params = { nearClear: 3, farClear: 5, nearRange: 4, farRange: 10, nearBlur: 2, farBlur: 6 };
		expect(computeCocRadius(20, 20, params)).toBe(0);
		expect(computeCocRadius(18, 20, params)).toBe(0);
		expect(computeCocRadius(24, 20, params)).toBe(0);
		expect(computeCocRadius(10, 20, params)).toBeCloseTo(2, 5);
		expect(computeCocRadius(40, 20, params)).toBeCloseTo(6, 5);
		expect(computeCocRadius(28, 20, params)).toBeGreaterThan(0);
		expect(computeCocRadius(28, 20, params)).toBeLessThan(6);
	});

	it('damps focus smoothly and scales clear band with camera zoom', () => {
		const next = dampFocus(10, 30, 0.05, 6);
		expect(next).toBeGreaterThan(10);
		expect(next).toBeLessThan(30);
		expect(lensForRadius(48).farClear).toBeGreaterThan(lensForRadius(16).farClear);
		expect(QUALITY_PRESETS.off.dofEnabled).toBe(false);
		expect(QUALITY_PRESETS.off.bloomEnabled).toBe(false);
		expect(QUALITY_PRESETS.high.dofEnabled).toBe(true);
		expect(QUALITY_PRESETS.high.bloomEnabled).toBe(true);
	});
});
