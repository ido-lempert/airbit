import { ChangeDetectionStrategy, Component, ElementRef, effect, input, OnDestroy, viewChild } from '@angular/core';

/**
 * Animated sound-wave strip. Near-ultrasound is inaudible, so this shows the
 * output level (from an AnalyserNode when given) as moving waves rather than
 * the raw 18-20 kHz waveform, which would just look like noise.
 */
@Component({
  selector: 'ab-audio-waveform',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<canvas #c aria-hidden="true"></canvas>`,
  styles: `:host { display: block; height: 72px; } canvas { width: 100%; height: 100%; display: block; }`,
})
export class AudioWaveform implements OnDestroy {
  readonly active = input(false);
  readonly analyser = input<AnalyserNode | null>(null);
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('c');
  private raf = 0;
  private level = 0;
  private buf: Float32Array<ArrayBuffer> | null = null;

  constructor() {
    effect(() => {
      this.active();
      if (!this.raf) this.raf = requestAnimationFrame((t) => this.draw(t));
    });
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.raf);
  }

  private draw(t: number): void {
    const el = this.canvas().nativeElement;
    const dpr = window.devicePixelRatio || 1;
    const w = el.clientWidth * dpr;
    const h = el.clientHeight * dpr;
    if (el.width !== w || el.height !== h) Object.assign(el, { width: w, height: h });
    const g = el.getContext('2d')!;
    g.clearRect(0, 0, w, h);

    let target = this.active() ? 0.55 : 0.04;
    const a = this.analyser();
    if (a && this.active()) {
      this.buf ??= new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(this.buf);
      let sum = 0;
      for (const v of this.buf) sum += v * v;
      target = Math.min(1, Math.sqrt(sum / this.buf.length) * 2.2);
    }
    this.level += (target - this.level) * 0.12;

    const css = getComputedStyle(el);
    const colors = [css.getPropertyValue('--accent'), css.getPropertyValue('--signal'), css.getPropertyValue('--muted')];
    for (let k = 0; k < 3; k++) {
      g.beginPath();
      g.lineWidth = (3 - k) * dpr;
      g.strokeStyle = colors[k]!.trim() || '#5ee';
      g.globalAlpha = 1 - k * 0.3;
      for (let x = 0; x <= w; x += 3 * dpr) {
        const u = x / w;
        const env = Math.sin(Math.PI * u);
        const y = h / 2 + Math.sin(u * (10 + k * 4) + t / (260 - k * 50) + k) * env * this.level * (h / 2.4);
        x === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
      }
      g.stroke();
    }
    g.globalAlpha = 1;
    this.raf = this.active() || this.level > 0.05 ? requestAnimationFrame((tt) => this.draw(tt)) : 0;
    if (!this.raf && !this.active()) this.raf = 0;
  }
}
