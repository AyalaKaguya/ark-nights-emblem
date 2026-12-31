/**
 * Slims public/maps/hotel/ for runtime delivery:
 * 1. Moves unused full scene.json (56.5 MB) to .qa/extraction/hotel/scene.json.
 * 2. Moves unused raw Unity RGBM lightmap/shadowmask PNGs to .qa/extraction/hotel/raw-textures/.
 * 3. Converts actively referenced runtime PNGs to WebP via headless Edge OffscreenCanvas
 *    ONLY when safe and smaller:
 *    - Detects RGBA textures with non-zero RGB stored under alpha=0 (Unity packed maps)
 *      via node:zlib and keeps them as bit-exact PNG so OffscreenCanvas cannot wipe RGB.
 *    - Skips any file whose WebP output is not smaller than the source PNG.
 */
import { chromium } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';

const ROOT = resolve(process.cwd());
const HOTEL_DIR = join(ROOT, 'public/maps/hotel');
const TEX_DIR = join(HOTEL_DIR, 'textures');
const RUNTIME_JSON = join(HOTEL_DIR, 'scene-runtime.json');
const SCENE_JSON = join(HOTEL_DIR, 'scene.json');
const QA_HOTEL = join(ROOT, '.qa/extraction/hotel');
const QA_SCENE_JSON = join(QA_HOTEL, 'scene.json');
const QA_RAW_TEX = join(QA_HOTEL, 'raw-textures');

const LOSSLESS_RE = /transparent|_N_|normal/i;

function pngHasHiddenRgbAtZeroAlpha(buf) {
	if (buf.length < 24 || buf[0] !== 137 || buf[1] !== 80 || buf[2] !== 78 || buf[3] !== 71) return false;
	let pos = 8;
	let width = 0;
	let height = 0;
	let colorType = 0;
	const idatChunks = [];
	while (pos + 8 <= buf.length) {
		const len = buf.readUInt32BE(pos);
		const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
		const data = buf.subarray(pos + 8, pos + 8 + len);
		pos += 12 + len;
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			colorType = data[9];
		} else if (type === 'IDAT') {
			idatChunks.push(data);
		}
	}
	if (colorType !== 6 || !width || !height) return false;
	const raw = inflateSync(Buffer.concat(idatChunks));
	const stride = width * 4;
	const prev = Buffer.alloc(stride);
	const row = Buffer.alloc(stride);
	for (let y = 0; y < height; y++) {
		const offset = y * (stride + 1);
		const filter = raw[offset];
		raw.copy(row, 0, offset + 1, offset + 1 + stride);
		if (filter === 1) {
			for (let i = 4; i < stride; i++) row[i] = (row[i] + row[i - 4]) & 255;
		} else if (filter === 2) {
			for (let i = 0; i < stride; i++) row[i] = (row[i] + prev[i]) & 255;
		} else if (filter === 3) {
			for (let i = 0; i < stride; i++) {
				const a = i >= 4 ? row[i - 4] : 0;
				row[i] = (row[i] + ((a + prev[i]) >> 1)) & 255;
			}
		} else if (filter === 4) {
			for (let i = 0; i < stride; i++) {
				const a = i >= 4 ? row[i - 4] : 0;
				const b = prev[i];
				const c = i >= 4 ? prev[i - 4] : 0;
				const p = a + b - c;
				const pa = Math.abs(p - a);
				const pb = Math.abs(p - b);
				const pc = Math.abs(p - c);
				const pr = pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
				row[i] = (row[i] + pr) & 255;
			}
		}
		row.copy(prev);
		if (y % 16 === 0) {
			for (let x = 0; x < stride; x += 4) {
				if (row[x + 3] === 0 && (row[x] | row[x + 1] | row[x + 2]) !== 0) return true;
			}
		}
	}
	return false;
}

async function dirSizeBytes(dir) {
	if (!existsSync(dir)) return 0;
	let total = 0;
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) total += await dirSizeBytes(full);
		else if (entry.isFile()) total += (await stat(full)).size;
	}
	return total;
}

const fmtMB = bytes => `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;

async function main() {
	const beforeTotal = await dirSizeBytes(HOTEL_DIR);
	console.log(`Before: public/maps/hotel = ${fmtMB(beforeTotal)}`);

	await mkdir(QA_HOTEL, { recursive: true });
	await mkdir(QA_RAW_TEX, { recursive: true });

	if (existsSync(SCENE_JSON)) {
		await rename(SCENE_JSON, QA_SCENE_JSON);
		console.log(`Moved scene.json -> .qa/extraction/hotel/scene.json`);
	}

	const runtime = JSON.parse(await readFile(RUNTIME_JSON, 'utf8'));
	const activePngs = new Set();
	for (const mat of runtime.materials ?? []) {
		for (const p of Object.values(mat.textures ?? {})) {
			if (typeof p === 'string' && p.toLowerCase().endsWith('.png')) {
				activePngs.add(p.split('/').pop());
			}
		}
	}
	for (const lm of runtime.lightmaps ?? []) {
		if (typeof lm.decodedPath === 'string' && lm.decodedPath.toLowerCase().endsWith('.png')) {
			activePngs.add(lm.decodedPath.split('/').pop());
		}
	}

	const allFiles = await readdir(TEX_DIR);
	let movedRaw = 0;
	let movedRawBytes = 0;
	for (const name of allFiles) {
		if (!name.toLowerCase().endsWith('.png')) continue;
		if (!activePngs.has(name)) {
			const src = join(TEX_DIR, name);
			const dst = join(QA_RAW_TEX, name);
			movedRawBytes += (await stat(src)).size;
			await rename(src, dst);
			movedRaw++;
		}
	}
	if (movedRaw > 0) {
		console.log(`Moved ${movedRaw} unused raw textures (${fmtMB(movedRawBytes)}) -> .qa/extraction/hotel/raw-textures/`);
	}

	const toConvert = [...activePngs].filter(name => existsSync(join(TEX_DIR, name)));
	const renamed = new Map();
	let pngBytes = 0;
	let webpBytes = 0;
	let skippedPacked = 0;
	let skippedLarger = 0;

	if (toConvert.length > 0) {
		const browser = await chromium.launch({ channel: 'msedge', headless: true });
		try {
			const page = await browser.newPage();
			for (const name of toConvert) {
				const src = join(TEX_DIR, name);
				const buf = await readFile(src);
				if (pngHasHiddenRgbAtZeroAlpha(buf)) {
					skippedPacked++;
					console.log(`  keep PNG ${name} (${fmtMB(buf.length)}) [packed RGB under alpha=0]`);
					continue;
				}
				const lossless = LOSSLESS_RE.test(name);
				const quality = lossless ? 1.0 : 0.90;
				const outB64 = await page.evaluate(async ({ b64, quality }) => {
					const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
					const blob = new Blob([bin], { type: 'image/png' });
					const bmp = await createImageBitmap(blob, {
						imageOrientation: 'none',
						premultiplyAlpha: 'none',
						colorSpaceConversion: 'none',
					});
					const canvas = new OffscreenCanvas(bmp.width, bmp.height);
					const ctx = canvas.getContext('2d');
					ctx.drawImage(bmp, 0, 0);
					bmp.close();
					const webpBlob = await canvas.convertToBlob({ type: 'image/webp', quality });
					const bytes = new Uint8Array(await webpBlob.arrayBuffer());
					let out = '';
					for (let i = 0; i < bytes.length; i += 0x8000) {
						out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
					}
					return btoa(out);
				}, { b64: buf.toString('base64'), quality });

				const outBuf = Buffer.from(outB64, 'base64');
				if (outBuf.length >= buf.length) {
					skippedLarger++;
					console.log(`  keep PNG ${name} (${fmtMB(buf.length)}) [webp ${fmtMB(outBuf.length)} not smaller]`);
					continue;
				}
				const outName = name.replace(/\.png$/i, '.webp');
				await writeFile(join(TEX_DIR, outName), outBuf);
				await unlink(src);
				pngBytes += buf.length;
				webpBytes += outBuf.length;
				renamed.set(name, outName);
				console.log(`  ${lossless ? 'lossless' : 'q=0.90  '} ${name} (${fmtMB(buf.length)}) -> ${outName} (${fmtMB(outBuf.length)})`);
			}
		} finally {
			await browser.close();
		}
	}

	const rewritePath = p => {
		if (typeof p !== 'string') return p;
		const file = p.split('/').pop();
		return file && renamed.has(file) ? p.slice(0, -file.length) + renamed.get(file) : p;
	};

	if (renamed.size > 0) {
		for (const mat of runtime.materials ?? []) {
			if (mat.textures) {
				for (const [k, v] of Object.entries(mat.textures)) mat.textures[k] = rewritePath(v);
			}
			if (mat.textureEnvs) {
				for (const env of Object.values(mat.textureEnvs)) {
					if (env && typeof env === 'object' && env.path) env.path = rewritePath(env.path);
				}
			}
		}
		for (const tex of runtime.textures ?? []) {
			if (tex && typeof tex === 'object' && tex.path) tex.path = rewritePath(tex.path);
		}
		for (const lm of runtime.lightmaps ?? []) {
			if (lm.decodedPath) lm.decodedPath = rewritePath(lm.decodedPath);
		}
		await writeFile(RUNTIME_JSON, JSON.stringify(runtime), 'utf8');
		console.log(`Converted ${renamed.size} textures (kept ${skippedPacked} packed, ${skippedLarger} larger): ${fmtMB(pngBytes)} -> ${fmtMB(webpBytes)} (saved ${fmtMB(pngBytes - webpBytes)})`);
	}

	const afterTotal = await dirSizeBytes(HOTEL_DIR);
	console.log(`After: public/maps/hotel = ${fmtMB(afterTotal)} (total reduction ${fmtMB(beforeTotal - afterTotal)})`);
}

main().catch(err => {
	console.error(err);
	process.exit(1);
});
