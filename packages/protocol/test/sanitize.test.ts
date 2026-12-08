import { describe, expect, it } from 'vitest';
import { sanitizeFilename, sanitizeMimeType } from '../src/sanitize.js';

describe('sanitizeFilename', () => {
  it.each([
    ['presentation.zip', 'presentation.zip'],
    ['../../etc/passwd', '_.._etc_passwd'],
    ['..\\windows\\system32', '_windows_system32'],
    ['.bashrc', 'bashrc'],
    ['invoice‮fdp.exe', 'invoice_fdp.exe'],
    ['CON.txt', '_CON.txt'],
    ['name. . ', 'name'],
    ['a\u0000b\nc.txt', 'a_b_c.txt'],
    ['', 'airbit-file'],
    ['...', 'airbit-file'],
    ['é.txt', 'é.txt'],
  ])('%j -> %j', (input, out) => expect(sanitizeFilename(input)).toBe(out));

  it('truncates long names but keeps the extension', () => {
    const s = sanitizeFilename('x'.repeat(300) + '.pdf');
    expect(s.endsWith('.pdf')).toBe(true);
    expect(new TextEncoder().encode(s).length).toBe(128);
  });
  it('does not split multibyte characters', () => {
    const s = sanitizeFilename('ש'.repeat(100) + '.txt', 20);
    expect(s).toBe('ש'.repeat(8) + '.txt');
  });
});

describe('sanitizeMimeType', () => {
  it.each([
    ['application/zip', 'application/zip'],
    ['Text/HTML; charset=utf-8', 'text/html'],
    ['image/svg+xml', 'image/svg+xml'],
    ['', 'application/octet-stream'],
    ['nonsense', 'application/octet-stream'],
    ['text/<script>', 'application/octet-stream'],
  ])('%j -> %j', (input, out) => expect(sanitizeMimeType(input)).toBe(out));
});
