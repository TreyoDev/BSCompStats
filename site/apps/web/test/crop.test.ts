import { describe, expect, it } from 'vitest';
import { fillZoom, settle, sides, WHOLE, zoomAt } from '../src/lib/crop';

describe('a picture in its square', () => {
  it('shows all of it at first, and fills the square where asked', () => {
    expect(sides(300, 150, WHOLE.zoom)).toEqual([1, 0.5]);
    expect(sides(300, 150, fillZoom(300, 150))).toEqual([2, 1]);
    expect(fillZoom(64, 64)).toBe(1);
  });
  it('is zoomed around the pointer', () => {
    const at = zoomAt({ zoom: 1, x: 0.1, y: 0 }, 2, 0.25, -0.25);
    // what was under the pointer is there still: (p - x) / zoom is the same before and after
    expect((0.25 - at.x) / 2).toBeCloseTo(0.15);
    expect((-0.25 - at.y) / 2).toBeCloseTo(-0.25);
  });
  it('never leaves the square, nor its limits, and is caught by the middle', () => {
    const far = settle(300, 150, { zoom: 100, x: 50, y: -50 });
    expect(far.zoom).toBe(8);
    expect(far.x - 4).toBeLessThan(0.5);
    expect(far.y + 2).toBeGreaterThan(-0.5);
    expect(settle(100, 100, { zoom: 0.01, x: 0.005, y: -0.3 })).toEqual({ zoom: 0.5, x: 0, y: -0.3 });
  });
});
