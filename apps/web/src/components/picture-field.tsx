'use client';

import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import { fillZoom, settle, sides, WHOLE, zoomAt, ZOOM_MAX, ZOOM_MIN, type Placed } from '@/lib/crop';

const SIDE = 512, BOX = 224;

function draw(canvas: HTMLCanvasElement, img: HTMLImageElement, at: Placed, side: number) {
  canvas.width = canvas.height = side;
  const c = canvas.getContext('2d')!;
  c.imageSmoothingQuality = 'high';
  const [w, h] = sides(img.naturalWidth || SIDE, img.naturalHeight || SIDE, at.zoom);
  c.drawImage(img, (0.5 + at.x - w / 2) * side, (0.5 + at.y - h / 2) * side, w * side, h * side);
}

/** The square as a PNG. Made at once, not later: a form being sent does not wait. */
function toFile(img: HTMLImageElement, at: Placed): File {
  let bytes = new Uint8Array();
  for (const side of [SIDE, 384, 256]) {
    const canvas = document.createElement('canvas');
    draw(canvas, img, at, side);
    bytes = Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1]!), (ch) => ch.charCodeAt(0));
    if (bytes.length <= 1024 * 1024) break;
  }
  return new File([bytes], 'picture.png', { type: 'image/png' });
}

/** The square as it will be, small. */
function Small({ img, at, size, round }: { img: HTMLImageElement; at: Placed; size: number; round: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => { if (ref.current) draw(ref.current, img, at, size * 2); }, [img, at, size]);
  return <canvas ref={ref} aria-hidden className={`shrink-0 ${round ? 'rounded-full' : ''}`} style={{ width: size, height: size }} />;
}

/**
 * The file field of a form ("file") for a logo or a player's picture, with a square to move and size the picture in before it is saved.
 * Left as it was, a picture is sent as the file it is (an SVG stays one); moved, sized or over 1 MB, the square is sent as a PNG.
 */
export function PictureField({ label, current, name, color, round = false }: { label: string; current?: string | null; name: string; color?: string; round?: boolean }) {
  const input = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [at, setAt] = useState<Placed>(WHOLE);
  const [trouble, setTrouble] = useState('');
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const size = useRef(0);
  const w = img?.naturalWidth || SIDE, h = img?.naturalHeight || SIDE;
  const move = useCallback((f: (at: Placed) => Placed) => setAt((now) => settle(w, h, f(now))), [w, h]);

  const show = async (blob: Blob) => {
    setTrouble('');
    const url = URL.createObjectURL(blob), next = new Image();
    next.src = url;
    try {
      await next.decode();
      size.current = blob.size;
      setAt(WHOLE);
      setImg(next);
    } catch {
      setImg(null);
      if (input.current) input.current.value = '';
      setTrouble('This picture cannot be opened. Use a PNG, JPEG, WebP, GIF or SVG.');
    }
  };
  const cancel = () => { if (input.current) input.current.value = ''; setImg(null); setTrouble(''); };
  const adjust = async () => {
    try {
      const r = await fetch(current!);
      if (!r.ok) throw new Error();
      await show(await r.blob());
    } catch { setTrouble('The picture could not be loaded. Try again.'); }
  };
  useEffect(() => () => { if (img) URL.revokeObjectURL(img.src); }, [img]);

  // What is sent is put in as the form is read, so it is always what is on the screen.
  useEffect(() => {
    const form = input.current?.form;
    if (!form || !img) return;
    const put = (e: FormDataEvent) => {
      const same = at.zoom === 1 && at.x === 0 && at.y === 0;
      if (same && (size.current <= 1024 * 1024 || !input.current?.files?.length)) return;
      e.formData.set('file', toFile(img, at));
    };
    form.addEventListener('formdata', put);
    return () => form.removeEventListener('formdata', put);
  }, [img, at]);

  useEffect(() => { if (img && canvas.current) draw(canvas.current, img, at, BOX * 2); }, [img, at]);

  // React's own wheel listener cannot keep the page from scrolling.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      move((a) => zoomAt(a, a.zoom * Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) / 500), (e.clientX - r.left) / r.width - 0.5, (e.clientY - r.top) / r.height - 0.5));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [img, move]);

  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const all = fingers.current, was = all.get(e.pointerId);
    if (!was) return;
    const r = e.currentTarget.getBoundingClientRect(), other = [...all].find(([id]) => id !== e.pointerId)?.[1];
    const now = { x: e.clientX, y: e.clientY };
    all.set(e.pointerId, now);
    const share = other ? 2 : 1, dx = (now.x - was.x) / r.width / share, dy = (now.y - was.y) / r.height / share;
    const apart = other ? Math.hypot(now.x - other.x, now.y - other.y) / Math.max(1, Math.hypot(was.x - other.x, was.y - other.y)) : 1;
    // Without settling, or the middle would hold it: that is done when it is let go.
    setAt((a) => { const p = { ...a, x: a.x + dx, y: a.y + dy }; return other ? zoomAt(p, p.zoom * apart, ((now.x + other.x) / 2 - r.left) / r.width - 0.5, ((now.y + other.y) / 2 - r.top) / r.height - 0.5) : p; });
  };
  const letGo = (e: PointerEvent) => { if (fingers.current.delete(e.pointerId)) move((a) => a); };
  const small = 'rounded-lg border border-edge px-2 py-1 text-xs hover:border-muted';

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={input}
          type="file"
          name="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
          aria-label={label}
          className="block max-w-[17rem] text-xs text-muted file:mr-3 file:rounded-lg file:border file:border-edge-strong file:bg-transparent file:px-3 file:py-1.5 file:text-xs file:text-ink"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void show(f); else cancel(); }}
        />
        {!img && current?.startsWith('/api/img/') && <button type="button" className={small} onClick={() => void adjust()}>Adjust</button>}
      </div>
      {trouble && <p role="alert" className="text-xs text-warn">{trouble}</p>}
      {img && (
        <div className="flex flex-wrap items-start gap-4">
          <div
            ref={box}
            role="group"
            tabIndex={0}
            aria-label="Drag to move the picture, or use the arrow keys, + and -"
            className={`relative cursor-grab touch-none select-none overflow-hidden border border-edge active:cursor-grabbing ${round ? 'rounded-full' : 'rounded-lg'}`}
            style={{ width: BOX, height: BOX, background: 'repeating-conic-gradient(#23262d 0% 25%, #181a1f 0% 50%) 0 0 / 16px 16px' }}
            onPointerDown={(e) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY }); }}
            onPointerMove={drag}
            onPointerUp={letGo}
            onPointerCancel={letGo}
            onKeyDown={(e) => {
              const by = e.shiftKey ? 0.1 : 0.02, to = ({ ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] } as Record<string, [number, number]>)[e.key];
              if (to) move((a) => ({ ...a, x: a.x + to[0], y: a.y + to[1] }));
              else if (e.key === '+' || e.key === '=') move((a) => zoomAt(a, a.zoom * 1.1));
              else if (e.key === '-') move((a) => zoomAt(a, a.zoom / 1.1));
              else return;
              e.preventDefault();
            }}
          >
            <canvas ref={canvas} aria-hidden className="pointer-events-none block h-full w-full" />
          </div>
          <div className="flex w-52 flex-col gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-faint">Size</span>
              <input
                type="range"
                min={Math.log(ZOOM_MIN)}
                max={Math.log(ZOOM_MAX)}
                step="any"
                value={Math.log(at.zoom)}
                onChange={(e) => { const z = Math.exp(Number(e.target.value)); move((a) => zoomAt(a, z)); }}
                className="w-full accent-[var(--color-accent)]"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={small} onClick={() => setAt(WHOLE)}>Whole picture</button>
              {fillZoom(w, h) > 1.001 && <button type="button" className={small} onClick={() => setAt({ zoom: fillZoom(w, h), x: 0, y: 0 })}>Fill the square</button>}
              <button type="button" className={small} onClick={cancel}>Cancel</button>
            </div>
            <div className="flex items-center gap-3">
              <Small img={img} at={at} size={48} round={round} />
              <Small img={img} at={at} size={20} round={round} />
              <span className="truncate text-sm font-medium" style={{ color }}>{name}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
