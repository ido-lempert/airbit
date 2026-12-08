import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { formatBytes, formatDuration, formatRate } from '@airbit/transfer';

/** Progress bar with bytes, percentage, speed, ETA and chunk counts. */
@Component({
  selector: 'ab-transfer-progress',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="pct()">
      <div class="fill" [style.width.%]="pct()"></div>
    </div>
    <div class="row main">
      <span>{{ done() }} / {{ total() }}</span>
      <strong>{{ pct() }}%</strong>
    </div>
    <dl class="row stats">
      <div><dt>Speed</dt><dd>{{ speed() }}</dd></div>
      <div><dt>Remaining</dt><dd>{{ eta() }}</dd></div>
      <div><dt>Chunks</dt><dd>{{ chunks() }} / {{ totalChunks() }}</dd></div>
    </dl>
  `,
  styles: `
    :host { display: block; }
    .bar { height: 10px; border-radius: 99px; background: color-mix(in srgb, var(--text) 10%, transparent); overflow: hidden; }
    .fill { height: 100%; border-radius: inherit; background: linear-gradient(90deg, var(--accent), var(--signal)); transition: width .4s; }
    .row { display: flex; justify-content: space-between; gap: 8px; }
    .main { margin-top: 8px; font-variant-numeric: tabular-nums; }
    .stats { margin: 10px 0 0; }
    .stats div { flex: 1; }
    dt { color: var(--muted); font-size: .75rem; text-transform: uppercase; letter-spacing: .06em; }
    dd { margin: 2px 0 0; font-variant-numeric: tabular-nums; }
  `,
})
export class TransferProgress {
  readonly bytesDone = input.required<number>();
  readonly bytesTotal = input.required<number>();
  readonly chunks = input.required<number>();
  readonly totalChunks = input.required<number>();
  readonly bytesPerSec = input(0);
  readonly etaSec = input(Number.NaN);
  /** Override for the percentage (e.g. airtime fraction on the sender). */
  readonly fraction = input<number | null>(null);

  readonly pct = computed(() => {
    const f = this.fraction() ?? (this.bytesTotal() > 0 ? this.bytesDone() / this.bytesTotal() : 0);
    return Math.floor(Math.min(1, Math.max(0, f)) * 100);
  });
  readonly done = computed(() => formatBytes(this.bytesDone()));
  readonly total = computed(() => formatBytes(this.bytesTotal()));
  readonly speed = computed(() => formatRate(this.bytesPerSec()));
  readonly eta = computed(() => formatDuration(this.etaSec()));
}
