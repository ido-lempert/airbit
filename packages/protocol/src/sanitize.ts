/**
 * Received filenames and MIME types are untrusted. These helpers turn them
 * into values that are safe to show and to pass to a save dialog.
 */

const FALLBACK_NAME = 'airbit-file';
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
// C0/C1 controls, path separators, characters Windows forbids, and bidi/zero-width
// formatting characters that can disguise an extension ("invoice‮fdp.exe").
const FORBIDDEN = /[\u0000-\u001f\u007f-\u009f/\\:*?"<>|​-‏‪-‮⁦-⁩﻿]/g;

function utf8Length(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** Truncates to `maxBytes` UTF-8 bytes without splitting a code point. */
function truncateUtf8(s: string, maxBytes: number): string {
  let out = '';
  let used = 0;
  for (const ch of s) {
    const n = utf8Length(ch);
    if (used + n > maxBytes) break;
    out += ch;
    used += n;
  }
  return out;
}

export function sanitizeFilename(raw: string, maxBytes = 128): string {
  let name = raw.normalize('NFC').replace(FORBIDDEN, '_').trim();
  name = name.replace(/^\.+/, ''); // no hidden files / ".." tricks
  name = name.replace(/[. ]+$/, ''); // Windows strips trailing dots/spaces

  const dot = name.lastIndexOf('.');
  let base = dot > 0 ? name.slice(0, dot) : name;
  let ext = dot > 0 ? name.slice(dot) : '';
  if (WINDOWS_RESERVED.test(base)) base = `_${base}`;
  if (utf8Length(ext) > 16) {
    base = name;
    ext = '';
  }
  base = truncateUtf8(base, maxBytes - utf8Length(ext));
  const result = base + ext;
  return base.length === 0 ? FALLBACK_NAME + ext : result;
}

const MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/;

export function sanitizeMimeType(raw: string): string {
  const mime = raw.trim().toLowerCase().split(';')[0]!.trim();
  return MIME_RE.test(mime) ? mime : 'application/octet-stream';
}
