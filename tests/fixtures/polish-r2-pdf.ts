export function fixturePdf(text?: string) {
  const escaped = text?.replace(/[\\()]/g, "\\$&");
  const stream =
    text === undefined
      ? "q 100 0 0 100 50 50 cm /Scan Do Q\n"
      : `BT /F1 14 Tf 50 720 Td (${escaped?.replaceAll("\n", ") Tj 0 -24 Td (")}) Tj ET\n`;
  const object =
    text === undefined
      ? "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 3 >>\nstream\n80>\nendstream"
      : "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  const resource =
    text === undefined ? "/XObject << /Scan 5 0 R >>" : "/Font << /F1 5 0 R >>";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 800] /Resources << ${resource} >> /Contents 4 0 R >>`,
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
    object,
  ];
  let bytes = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(bytes);
    bytes += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(bytes);
  bytes += "xref\n0 6\n0000000000 65535 f \n";
  for (const offset of offsets)
    bytes += `${String(offset).padStart(10, "0")} 00000 n \n`;
  bytes += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(bytes);
}
