/**
 * Safe DOM creation helpers — strictly avoids raw innerHTML interpolation.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function svgIcon(pathData: string, className = 'w-4 h-4'): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', pathData);
  svg.appendChild(path);
  return svg;
}

export function formatNumber(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function statusColorClass(status: string): string {
  const upper = status.toUpperCase();
  if (upper === 'LIVE' || upper === 'AVAILABLE' || upper === 'CONFIGURED' || upper === 'PASS' || upper === 'OK' || upper === 'ACTIVE') {
    return 'text-[#10B981]';
  }
  if (upper === 'ERROR' || upper === 'STALE' || upper === 'FAIL' || upper === 'REJECTED') {
    return 'text-[#EF4444]';
  }
  return 'text-[#F59E0B]';
}

export function statusSymbol(status: string): string {
  const upper = status.toUpperCase();
  if (upper === 'LIVE' || upper === 'AVAILABLE' || upper === 'CONFIGURED' || upper === 'PASS' || upper === 'OK' || upper === 'ACTIVE') {
    return '●';
  }
  if (upper === 'ERROR' || upper === 'STALE' || upper === 'FAIL' || upper === 'REJECTED') {
    return '■';
  }
  return '▲';
}
