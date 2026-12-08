import { ChangeDetectionStrategy, Component, computed, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { sessionLabel } from '@airbit/transfer';
import { ReceiverService } from '../../core/transfer/receiver.service';
import { saveFile } from '../../core/transfer/save';
import { FilePreview } from '../../components/file-preview/file-preview';
import { Radar } from '../../components/radar/radar';
import { TransferProgress } from '../../components/transfer-progress/transfer-progress';

@Component({
  selector: 'ab-listen',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Radar, FilePreview, TransferProgress, RouterLink],
  templateUrl: './listen.html',
  styleUrl: './listen.css',
})
export class Listen implements OnInit, OnDestroy {
  protected readonly rx = inject(ReceiverService);
  protected readonly s = this.rx.snapshot;
  protected readonly saved = signal('');
  protected readonly sessionLabel = sessionLabel;

  protected readonly progress = computed(() => {
    const s = this.s();
    return s.file ? s.receivedBytes / s.file.size : 0;
  });
  protected readonly statusLine = computed(() => {
    const s = this.s();
    switch (s.radar) {
      case 'initializing':
        return 'Starting the microphone…';
      case 'scanning':
        return 'Listening for nearby Airbit broadcasts. Ordinary noise is ignored.';
      case 'signal':
        return `Airbit signal found, reading ${s.signal.total ? `${s.signal.bytes}/${s.signal.total} bytes` : 'header'}…`;
      case 'metadata':
        return 'File found. Waiting for the first chunk…';
      case 'receiving':
        return s.state === 'verifying' ? 'Verifying…' : 'Receiving…';
      default:
        return '';
    }
  });
  protected readonly toneBars = computed(() => {
    const m = this.rx.mic();
    return (m?.levels ?? [0, 0, 0, 0]).map((db) => Math.max(0, Math.min(100, ((db - (m?.floorDb ?? -120)) / 50) * 100)));
  });

  ngOnInit(): void {
    void this.rx.start();
  }

  ngOnDestroy(): void {
    this.rx.stop();
  }

  async save(): Promise<void> {
    const data = this.rx.result;
    const f = this.s().file;
    if (!data || !f) return;
    const r = await saveFile(data, f.name);
    this.saved.set(r === 'saved' ? 'Saved.' : r === 'downloaded' ? 'Downloaded.' : '');
  }

  again(): void {
    this.saved.set('');
    this.rx.listenAgain();
  }
}
