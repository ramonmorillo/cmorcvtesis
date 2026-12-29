import { describe, expect, it } from 'vitest';

import { buildZip } from '../src/utils/zipWriter';

/** Lee el directorio central, como hace un descompresor. */
function readZip(zip: Uint8Array): Record<string, string> {
  const view = new DataView(zip.buffer);
  const decoder = new TextDecoder();
  const end = zip.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  let entry = view.getUint32(end + 16, true);
  const files: Record<string, string> = {};
  for (let i = 0; i < view.getUint16(end + 10, true); i += 1) {
    expect(view.getUint32(entry, true)).toBe(0x02014b50);
    const size = view.getUint32(entry + 24, true);
    const nameLength = view.getUint16(entry + 28, true);
    const local = view.getUint32(entry + 42, true);
    const name = decoder.decode(zip.subarray(entry + 46, entry + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true);
    files[name] = decoder.decode(zip.subarray(start, start + size));
    entry += 46 + nameLength;
  }
  return files;
}

describe('buildZip', () => {
  it('se abre y contiene todos los archivos con nombres en UTF-8', () => {
    const encoder = new TextEncoder();
    const zip = buildZip([
      { name: 'a.csv', data: encoder.encode('uno') },
      { name: 'medicación.sps', data: encoder.encode('dos') },
    ]);
    expect(readZip(zip)).toEqual({ 'a.csv': 'uno', 'medicación.sps': 'dos' });
  });
});
