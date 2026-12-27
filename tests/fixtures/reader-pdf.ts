export function buildFixturePdf(
  pages: string[], doi?: string, drawings: Record<number, string> = {},
): Buffer {
  const objects: string[] = [];
  const pageObjNums: number[] = [];
  const fontObjNum = 3 + pages.length * 2;
  const outlineRoot = fontObjNum + 1;
  const outlineFirst = outlineRoot + 1;
  const outlineChild = outlineRoot + 2;
  const namedDestinations = outlineRoot + 3;
  const metadata = namedDestinations + 1;

  objects.push(
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Outlines ${outlineRoot} 0 R /Names << /Dests ${namedDestinations} 0 R >>${doi ? ` /Metadata ${metadata} 0 R` : ""} >>\nendobj\n`,
  );
  objects.push("");

  for (let i = 0; i < pages.length; i++) {
    const pageObjNum = 3 + i * 2;
    const contentObjNum = 4 + i * 2;
    pageObjNums.push(pageObjNum);

    const words = pages[i]!.split(/\s+/);
    const wrapped: string[] = [];
    let current = "";
    for (const word of words) {
      if (current && current.length + 1 + word.length > 62) {
        wrapped.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    if (current) wrapped.push(current);

    const commands = wrapped.map((line, idx) => {
      const escaped = line
        .replace(/\\/g, "\\\\")
        .replace(/\(/g, "\\(")
        .replace(/\)/g, "\\)");
      return idx === 0
        ? `50 720 Td\n(${escaped}) Tj`
        : `0 -22 Td\n(${escaped}) Tj`;
    });
    const stream = `BT\n/F1 13 Tf\n${commands.join("\n")}\nET\n${drawings[i + 1] ?? ""}`;

    objects.push(
      `${pageObjNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjNum} 0 R >> >> /Contents ${contentObjNum} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjNum} 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream\nendobj\n`,
    );
  }

  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`;
  objects.push(
    `${fontObjNum} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
    `${outlineRoot} 0 obj\n<< /Type /Outlines /First ${outlineFirst} 0 R /Last ${outlineFirst} 0 R /Count 2 >>\nendobj\n`,
    `${outlineFirst} 0 obj\n<< /Title (Introduction) /Parent ${outlineRoot} 0 R /First ${outlineChild} 0 R /Last ${outlineChild} 0 R /Count 1 /Dest [3 0 R /Fit] >>\nendobj\n`,
    `${outlineChild} 0 obj\n<< /Title (Experiments) /Parent ${outlineFirst} 0 R /Dest (exp) >>\nendobj\n`,
    `${namedDestinations} 0 obj\n<< /Names [(exp) [5 0 R /Fit]] >>\nendobj\n`,
  );
  if (doi) {
    const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/"><prism:doi>${doi}</prism:doi></rdf:Description></rdf:RDF></x:xmpmeta>`;
    objects.push(`${metadata} 0 obj\n<< /Type /Metadata /Subtype /XML /Length ${Buffer.byteLength(xmp, "latin1")} >>\nstream\n${xmp}\nendstream\nendobj\n`);
  }

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]!).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}
