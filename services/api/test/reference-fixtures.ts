import { deflateSync } from 'node:zlib';

// Synthetic RGB image fixture with known dimensions, independent of the production decoder.
export function pngFixture(width = 4, height = 3): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = -1;
    for (const byte of body) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length);
    body.copy(out, 4);
    out.writeUInt32BE(~crc >>> 0, out.length - 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width * 3 + 1) * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function pdfFixture(withTable = false): Buffer {
  const text =
    '0.8 0.1 0.2 rg 20 20 100 60 re f BT /F1 12 Tf 30 180 Td (Brand Book Spec: 2400mm x 600mm Halo Sign) Tj ET' +
    (withTable
      ? ' 0 g 20 210 200 60 re S 120 210 m 120 270 l S 20 240 m 220 240 l S' +
        ' BT /F1 12 Tf 30 252 Td (Element) Tj ET BT /F1 12 Tf 130 252 Td (Finish) Tj ET' +
        ' BT /F1 12 Tf 30 222 Td (Halo sign) Tj ET BT /F1 12 Tf 130 222 Td (Satin brass) Tj ET'
      : '');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
  ];
  let contents = '%PDF-1.4\n';
  const offsets = [];
  for (const [i, object] of objects.entries()) {
    offsets.push(contents.length);
    contents += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = contents.length;
  contents += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) contents += `${String(offset).padStart(10, '0')} 00000 n \n`;
  contents += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(contents, 'ascii');
}
