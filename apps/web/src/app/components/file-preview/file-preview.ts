import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { formatBytes } from '@airbit/transfer';

type Kind = 'image' | 'audio' | 'video' | 'text' | 'archive' | 'pdf' | 'file';

const ICONS: Record<Kind, string> = {
  image: 'M4 5h16v14H4z M4 16l5-5 4 4 3-3 4 4 M15 9.5a1.5 1.5 0 1 0 0-.01',
  audio: 'M9 18V6l10-2v12 M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0 M19 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  video: 'M3 6h13v12H3z M16 10l5-3v10l-5-3',
  text: 'M6 3h9l4 4v14H6z M15 3v4h4 M9 12h7 M9 15h7 M9 18h5',
  archive: 'M6 3h9l4 4v14H6z M11 4v2 M11 7v2 M11 10v2 M10 13h2v3h-2z',
  pdf: 'M6 3h9l4 4v14H6z M15 3v4h4 M9 17v-4h2a1.5 1.5 0 0 1 0 3H9',
  file: 'M6 3h9l4 4v14H6z M15 3v4h4',
};

function kindOf(mime: string, ext: string): Kind {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (/zip|tar|gzip|7z|rar|compressed/.test(mime) || ['zip', 'gz', 'tgz', '7z', 'rar'].includes(ext)) return 'archive';
  if (mime.startsWith('text/') || mime === 'application/json' || ['txt', 'md', 'csv', 'json'].includes(ext)) return 'text';
  return 'file';
}

/** File card: icon, name, type and size. Name and type are shown as text only (untrusted input). */
@Component({
  selector: 'ab-file-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="icon" [attr.data-kind]="kind()">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path [attr.d]="icon()" /></svg>
      @if (ext()) {
        <span class="ext">{{ ext() }}</span>
      }
    </div>
    <div class="meta">
      <div class="name" [title]="name()">{{ name() }}</div>
      <div class="sub">{{ mimeType() }} · {{ size() }}</div>
      <ng-content />
    </div>
  `,
  styles: `
    :host { display: flex; gap: 14px; align-items: center; min-width: 0; }
    .icon { position: relative; flex: none; width: 52px; height: 52px; border-radius: 14px; display: grid; place-items: center;
      background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--accent); }
    .icon svg { width: 28px; height: 28px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
    .ext { position: absolute; bottom: -6px; right: -6px; font-size: 10px; font-weight: 700; text-transform: uppercase;
      background: var(--accent); color: var(--bg); border-radius: 6px; padding: 1px 5px; max-width: 48px; overflow: hidden; text-overflow: ellipsis; }
    .meta { min-width: 0; flex: 1; }
    .name { font-weight: 600; font-size: 1.05rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sub { color: var(--muted); font-size: .85rem; margin-top: 2px; overflow-wrap: anywhere; }
  `,
})
export class FilePreview {
  readonly name = input.required<string>();
  readonly mimeType = input.required<string>();
  readonly bytes = input.required<number>();
  readonly extension = input('');
  readonly ext = computed(() => {
    const e = this.extension() || (this.name().includes('.') ? this.name().split('.').pop()! : '');
    return e.slice(0, 5);
  });
  readonly kind = computed(() => kindOf(this.mimeType(), this.ext().toLowerCase()));
  readonly icon = computed(() => ICONS[this.kind()]);
  readonly size = computed(() => formatBytes(this.bytes()));
}
