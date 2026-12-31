import { useEffect, useRef } from 'preact/hooks';

const base = import.meta.env.BASE_URL;
const uiAsset = (file: string) => `${base}ui/${file}.png`;

interface MinimapProps {
	onAction: (name: string) => void;
	onMount?: () => void;
}

export function MinimapPanel({ onAction, onMount }: MinimapProps) {
	const ref = useRef<SVGSVGElement | null>(null);

	useEffect(() => {
		onMount?.();
	}, [onMount]);

	return (
		<aside class="minimap" aria-label="地图">
			<span class="map-location">黄昏旅邸</span>
			<div class="minimap-circle">
				<svg
					ref={ref}
					id="ark-minimap"
					viewBox="0 0 200 200"
					width="100%"
					height="100%"
					role="img"
					aria-label="黄昏旅邸原地图"
					style={{ display: 'block', borderRadius: '50%' }}
				>
					<defs>
						<clipPath id="ark-map-clip"><circle cx="100" cy="100" r="97" /></clipPath>
						<radialGradient id="ark-map-vignette">
							<stop offset="55%" stop-color="#041c12" stop-opacity="0" />
							<stop offset="100%" stop-color="#041c12" stop-opacity=".64" />
						</radialGradient>
					</defs>
					<g clip-path="url(#ark-map-clip)">
						<rect width="200" height="200" fill="#1b3026" />
						<g data-map-terrain>
							<image href={`${base}ui/minimap.png`} x="0" y="0" width="64" height="64" />
						</g>
						<g data-map-landmarks />
						<g data-map-units />
						<rect width="200" height="200" fill="url(#ark-map-vignette)" pointer-events="none" />
					</g>
					<circle cx="100" cy="100" r="97" fill="none" stroke="#b9a46b" stroke-width="1.1" />
					<circle cx="100" cy="100" r="93.5" fill="none" stroke="#736b46" stroke-width=".5" opacity=".8" />
					<g data-map-camera>
						<path d="M94 89l6-10 6 10-6-3z" fill="#f4e3af" stroke="#1a3027" stroke-width=".7" opacity=".95" />
					</g>
				</svg>
			</div>
			<span class="map-north" aria-hidden="true">N</span>
			<div class="map-utilities">
				<button type="button" class="utility-button" data-action="mapOut" aria-label="缩小地图" onClick={() => onAction('mapOut')}>
					<img src={uiAsset('icons/move')} alt="" draggable={false} />
				</button>
				<button type="button" class="utility-button" data-action="mapZoom" aria-label="放大地图" onClick={() => onAction('mapZoom')}>
					<img src={uiAsset('icons/focus')} alt="" draggable={false} />
				</button>
				<button type="button" class="utility-button" data-action="graphics" aria-label="画质设置" onClick={() => onAction('graphics')}>
					<img src={uiAsset('icons/passive')} alt="" draggable={false} />
				</button>
				<button type="button" class="utility-button" data-action="help" aria-label="菜单" onClick={() => onAction('help')}>
					<img src={uiAsset('icons/menu')} alt="" draggable={false} />
				</button>
			</div>
		</aside>
	);
}
