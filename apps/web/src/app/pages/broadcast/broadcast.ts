import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, OnDestroy, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { formatBytes, formatDuration, ROBUST_LONG_BROADCAST_SEC, ROBUST_MAX_FILE, sessionLabel } from '@airbit/transfer';
import { SenderService } from '../../core/transfer/sender.service';
import { AudioWaveform } from '../../components/audio-waveform/audio-waveform';
import { FilePreview } from '../../components/file-preview/file-preview';
import { TransferProgress } from '../../components/transfer-progress/transfer-progress';

const LABELS: Record<string, string> = {
  idle: 'Choose a file to broadcast',
  'file-picker': 'Choosing a file…',
  initializing: 'Preparing…',
  'broadcasting-metadata': 'Announcing the file',
  'broadcasting-chunks': 'Broadcasting',
  completed: 'Broadcast finished',
  failed: 'Broadcast failed',
  cancelled: 'Broadcast stopped',
};

@Component({
  selector: 'ab-broadcast',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AudioWaveform, FilePreview, TransferProgress, RouterLink],
  templateUrl: './broadcast.html',
  styleUrl: './broadcast.css',
})
export class Broadcast implements OnDestroy {
  protected readonly tx = inject(SenderService);
  protected readonly s = this.tx.snapshot;
  protected readonly f = this.tx.outgoing;
  protected readonly sessionLabel = sessionLabel;
  protected readonly maxSize = formatBytes(ROBUST_MAX_FILE);
  private readonly picker = viewChild.required<ElementRef<HTMLInputElement>>('picker');

  protected readonly label = computed(() => LABELS[this.s().state] ?? '');
  protected readonly onAir = computed(() => this.s().state.startsWith('broadcasting'));
  protected readonly finished = computed(() => ['completed', 'failed', 'cancelled'].includes(this.s().state));
  protected readonly duration = computed(() => formatDuration(this.f()?.duration ?? NaN));
  protected readonly long = computed(() => (this.f()?.duration ?? 0) > ROBUST_LONG_BROADCAST_SEC);

  ngOnDestroy(): void {
    if (this.onAir()) void this.tx.stop();
  }

  choose(): void {
    this.tx.pickingFile();
    const el = this.picker().nativeElement;
    el.value = '';
    el.click();
  }

  picked(ev: Event): void {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (file) void this.tx.broadcast(file);
    else this.tx.cancelPicking();
  }
}
