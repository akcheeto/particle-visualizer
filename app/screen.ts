// What the window shows: the lanes, their glow, and the lines over them.
import { inkLayer, inkStage } from '../src/ink';

type Lit = Parameters<ReturnType<typeof inkLayer>['draw']>[7];
interface Grains { out: Float32Array; visible: number; activity: number }
export interface Screen {
  canvas: HTMLCanvasElement;
  /** Start a frame of `w` by `h` pixels. */
  clear(w: number, h: number): void;
  /** One lane, `y` pixels down and `h` tall. `size` scales the grains with the frame. */
  lane(y: number, w: number, h: number, grains: Grains, size: number, presence: number, lit: Lit, middle: number, cleared: number): void;
  /** A rectangle in a #rrggbb or #rrggbbaa color. */
  rect(x: number, y: number, w: number, h: number, color: string): void;
}

/** Copies the grains into the window's canvas and blurs their glow there. */
function layered(canvas: HTMLCanvasElement): Screen {
  const g = canvas.getContext('2d', { alpha: false })!, ink = inkLayer();
  const blur = document.createElement('canvas'), soft = blur.getContext('2d')!;
  return {
    canvas,
    clear(w, h) {
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w; canvas.height = h;
        blur.width = Math.ceil(w / 5); blur.height = Math.ceil(h / 5);
      }
      g.globalCompositeOperation = 'source-over';
      g.fillStyle = '#04050a';
      g.fillRect(0, 0, w, h);
    },
    lane(y, w, h, grains, size, presence, lit, middle, cleared) {
      ink.draw(w, h, grains.out, grains.visible, size, presence, grains.activity, lit, middle, cleared);
      if (blur.height !== Math.ceil(h / 5)) blur.height = Math.ceil(h / 5);
      g.save();
      g.beginPath(); g.rect(0, y, w, h); g.clip();
      g.globalCompositeOperation = 'lighter';
      soft.clearRect(0, 0, blur.width, blur.height);
      soft.drawImage(ink.canvas, 0, 0, blur.width, blur.height);
      g.globalAlpha = .16; g.filter = 'blur(9px)';
      g.drawImage(blur, 0, y, w, h);
      g.filter = 'none'; g.globalAlpha = 1;
      g.drawImage(ink.canvas, 0, y);
      g.restore();
    },
    rect(x, y, w, h, color) { g.fillStyle = color; g.fillRect(x, y, w, h); },
  };
}

/** Draws it all on the graphics chip. The window's canvas makes way for its own. */
function direct(canvas: HTMLCanvasElement): Screen {
  const ink = inkStage(), colors = new Map<string, number[]>();
  ink.canvas.id = canvas.id;
  canvas.replaceWith(ink.canvas);
  const parts = (color: string) => {
    let c = colors.get(color);
    if (!c) colors.set(color, c = (color.slice(1) + 'ff').slice(0, 8).match(/../g)!.map(v => parseInt(v, 16) / 255));
    return c;
  };
  return {
    canvas: ink.canvas,
    clear: ink.clear,
    lane(y, _w, h, grains, size, presence, lit, middle, cleared) {
      ink.draw(y, h, grains.out, grains.visible, size, presence, grains.activity, lit, middle, cleared);
    },
    rect(x, y, w, h, color) { ink.rect(x, y, w, h, parts(color)); },
  };
}

/** WebKit, which shows the page on a Mac, has no blur for a 2D canvas, and copies into one slowly. */
export const screenOn = (canvas: HTMLCanvasElement): Screen =>
  'filter' in CanvasRenderingContext2D.prototype && !new URLSearchParams(location.search).has('direct') ? layered(canvas) : direct(canvas);
