/** Where a picture lies in its square: its middle, off the square's middle, in squares; zoom 1 shows all of it. */
export interface Placed { zoom: number; x: number; y: number }

export const WHOLE: Placed = { zoom: 1, x: 0, y: 0 };
export const ZOOM_MIN = 0.5, ZOOM_MAX = 8;

/** The picture's sides in squares, at this zoom. */
export function sides(w: number, h: number, zoom: number): [number, number] {
  const long = Math.max(w, h);
  return [(w / long) * zoom, (h / long) * zoom];
}

/** The zoom at which nothing of the square is left empty. */
export const fillZoom = (w: number, h: number): number => Math.min(ZOOM_MAX, Math.max(w, h) / Math.min(w, h));

/** Kept in reach: the zoom within its limits, never dragged out of sight, and caught by the middle when it is almost there. */
export function settle(w: number, h: number, at: Placed): Placed {
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, at.zoom));
  const one = (v: number, side: number) => {
    const most = (side + 1) / 2 - Math.min(0.2, side / 2);
    return Math.abs(v) < 0.012 ? 0 : Math.min(most, Math.max(-most, v));
  };
  const [sw, sh] = sides(w, h, zoom);
  return { zoom, x: one(at.x, sw), y: one(at.y, sh) };
}

/** Another zoom around a point of the square (off its middle, in squares), which stays where it is. */
export function zoomAt(at: Placed, zoom: number, px = 0, py = 0): Placed {
  const to = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom)), by = to / at.zoom;
  return { zoom: to, x: px + (at.x - px) * by, y: py + (at.y - py) * by };
}
