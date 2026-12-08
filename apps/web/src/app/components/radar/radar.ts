import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { RadarState } from '@airbit/transfer';

const LABELS: Record<RadarState, string> = {
  idle: 'Idle',
  initializing: 'Initializing',
  scanning: 'Scanning',
  signal: 'Signal detected',
  metadata: 'Metadata received',
  receiving: 'Receiving',
  completed: 'Completed',
  failed: 'Failed',
};

/** Animated radar. Purely presentational: it shows the state it is given. */
@Component({
  selector: 'ab-radar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="radar" [attr.data-state]="state()" role="img" [attr.aria-label]="label()">
      <svg viewBox="0 0 200 200" aria-hidden="true">
        <defs>
          <radialGradient id="ab-sweep" cx="100" cy="100" r="96" gradientUnits="userSpaceOnUse">
            <stop offset="0" stop-color="currentColor" stop-opacity="0" />
            <stop offset="1" stop-color="currentColor" stop-opacity=".45" />
          </radialGradient>
        </defs>
        <circle class="grid" cx="100" cy="100" r="96" />
        <circle class="grid" cx="100" cy="100" r="64" />
        <circle class="grid" cx="100" cy="100" r="32" />
        <line class="grid" x1="4" y1="100" x2="196" y2="100" />
        <line class="grid" x1="100" y1="4" x2="100" y2="196" />
        <g class="sweep"><path d="M100 100 L100 4 A96 96 0 0 1 183 52 Z" fill="url(#ab-sweep)" /></g>
        <circle class="pulse p1" cx="100" cy="100" r="30" />
        <circle class="pulse p2" cx="100" cy="100" r="30" />
        <circle class="progress-track" cx="100" cy="100" r="96" />
        <circle
          class="progress"
          cx="100"
          cy="100"
          r="96"
          pathLength="100"
          [attr.stroke-dasharray]="progressDash()"
          transform="rotate(-90 100 100)"
        />
        <circle class="blip" cx="138" cy="62" r="7" />
        <circle class="core" cx="100" cy="100" r="9" />
        <path class="check" d="M78 101 l15 15 l30 -32" />
        <path class="cross" d="M82 82 l36 36 M118 82 l-36 36" />
      </svg>
    </div>
    <p class="radar-label" aria-live="polite">{{ label() }}</p>
  `,
  styleUrl: './radar.css',
})
export class Radar {
  readonly state = input.required<RadarState>();
  /** 0..1, shown as a ring while receiving. */
  readonly progress = input(0);
  readonly label = computed(() => LABELS[this.state()]);
  readonly progressDash = computed(() => `${Math.round(this.progress() * 1000) / 10} 100`);
}
