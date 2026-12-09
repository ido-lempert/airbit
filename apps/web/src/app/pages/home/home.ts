import { ChangeDetectionStrategy, Component, ElementRef, inject, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { audioContext, audioSupport } from '../../core/audio/web-audio';
import { SenderService } from '../../core/transfer/sender.service';

@Component({
  selector: 'ab-home',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="hero">
      <svg class="logo" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r="6" />
        <path d="M20 20a17 17 0 0 0 0 24 M44 20a17 17 0 0 1 0 24 M12 12a28 28 0 0 0 0 40 M52 12a28 28 0 0 1 0 40" />
      </svg>
      <h1>Airbit</h1>
      <p class="tagline">Move files through sound.</p>
    </section>

    <div class="actions">
      <button class="big primary" type="button" (click)="listen()">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z M5 11a7 7 0 0 0 14 0 M12 18v3" /></svg>
        Listen
      </button>
      <button class="big" type="button" (click)="broadcast()">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6L8 10z M16 9a4 4 0 0 1 0 6 M18.5 6.5a8 8 0 0 1 0 11" /></svg>
        Broadcast
      </button>
      <input #picker type="file" hidden (change)="picked($event)" (cancel)="sender.cancelPicking()" />
    </div>

    <p class="capability" [class.bad]="!support.ok">
      <span class="dot"></span>
      @if (support.ok) {
        Audio ready · near-ultrasonic 18–20 kHz
      } @else {
        {{ support.problems.join(' ') }}
      }
    </p>
  `,
  styleUrl: './home.css',
})
export class Home {
  private readonly router = inject(Router);
  protected readonly sender = inject(SenderService);
  protected readonly support = audioSupport();
  private readonly picker = viewChild.required<ElementRef<HTMLInputElement>>('picker');

  listen(): void {
    void audioContext().catch(() => {}); // unlock audio inside the tap
    void this.router.navigate(['/listen']);
  }

  broadcast(): void {
    void audioContext().catch(() => {});
    this.sender.pickingFile();
    const el = this.picker().nativeElement;
    el.value = '';
    el.click();
  }

  picked(ev: Event): void {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return this.sender.cancelPicking();
    void this.sender.broadcast(file);
    void this.router.navigate(['/broadcast']);
  }
}
