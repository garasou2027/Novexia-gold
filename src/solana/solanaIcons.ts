/**
 * Inline SVG icons for the Solana & Phantom-compatible workspace.
 * Zero external asset requests.
 */

export function solanaLogoSvg(size = 20): string {
  const id = `sol-g-${size}`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 397.7 311.7" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="flex-shrink:0">
    <defs>
      <linearGradient id="${id}" x1="360.88" y1="351.46" x2="141.21" y2="-69.29" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#00FFA3"/>
        <stop offset="1" stop-color="#DC1FFF"/>
      </linearGradient>
    </defs>
    <path d="M64.6 237.9c2.4-2.4 5.7-3.8 9.2-3.8h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1l62.7-62.7z" fill="url(#${id})"/>
    <path d="M64.6 3.8C67.1 1.4 70.4 0 73.8 0h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1L64.6 3.8z" fill="url(#${id})"/>
    <path d="M333.1 120.1c-2.4-2.4-5.7-3.8-9.2-3.8H6.5c-5.8 0-8.7 7-4.6 11.1l62.7 62.7c2.4 2.4 5.7 3.8 9.2 3.8h317.4c5.8 0 8.7-7 4.6-11.1l-62.7-62.7z" fill="url(#${id})"/>
  </svg>`;
}

export function phantomGhostSvg(size = 20): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="flex-shrink:0">
    <defs>
      <linearGradient id="ph-g-${size}" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#AB9FF2"/>
        <stop offset="1" stop-color="#6D4AFF"/>
      </linearGradient>
    </defs>
    <path d="M32 6C18.745 6 8 16.745 8 30v19.2c0 2.5 2.7 4 4.8 2.6l5.6-3.7c1.2-.8 2.7-.8 3.9 0l3.8 2.5c1.2.8 2.8.8 4 0l3.8-2.5c1.2-.8 2.7-.8 3.9 0l3.8 2.5c1.2.8 2.8.8 4 0l5.6-3.7c2.1-1.4 4.8-.1 4.8 2.6V30C56 16.745 45.255 6 32 6Z" fill="url(#ph-g-${size})"/>
    <ellipse cx="25.5" cy="27.5" rx="3.4" ry="4.4" fill="#0B0E14"/>
    <ellipse cx="38.5" cy="27.5" rx="3.4" ry="4.4" fill="#0B0E14"/>
    <circle cx="26.5" cy="26.2" r="1.2" fill="#FFFFFF" fill-opacity="0.75"/>
    <circle cx="39.5" cy="26.2" r="1.2" fill="#FFFFFF" fill-opacity="0.75"/>
  </svg>`;
}

export function shieldLockSvg(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
    <rect x="9" y="11" width="6" height="5" rx="1"/>
    <path d="M10 11V9a2 2 0 1 1 4 0v2"/>
  </svg>`;
}

export function keyIconSvg(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0">
    <circle cx="7.5" cy="15.5" r="5.5"/>
    <path d="m21 2-9.6 9.6"/>
    <path d="m15.5 7.5 3 3L22 7l-3-3"/>
  </svg>`;
}

export function trashIconSvg(size = 15): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0">
    <polyline points="3 6 5 6 21 6"/>
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
    <path d="M10 11v6M14 11v6"/>
    <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
  </svg>`;
}
