import { randomInt } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

const palette = {
  red: [255, 0, 0],
  green: [0, 180, 0],
  blue: [0, 0, 255],
  yellow: [255, 255, 0],
  black: [0, 0, 0],
  white: [255, 255, 255],
} as const;

function chunk(type: string, data: Buffer) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length);
  out.write(type, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
  return out;
}

// Generate in memory. Neither the prompt nor the PNG metadata contains the answer.
export function probeImage() {
  const names = Object.keys(palette) as (keyof typeof palette)[];
  const colors = Array.from({ length: 6 }, () => names[randomInt(names.length)]!);
  const size = 64;
  const width = size * colors.length;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2; // RGB
  const stride = 1 + width * 3;
  const pixels = Buffer.alloc(stride * size, 128);
  for (let y = 0; y < size; y++) {
    pixels[y * stride] = 0;
    if (y < 4 || y >= size - 4) continue;
    for (const [i, name] of colors.entries()) {
      const start = y * stride + 1 + (i * size + 4) * 3;
      pixels.fill(Buffer.from(palette[name]), start, start + (size - 8) * 3);
    }
  }
  return {
    colors,
    bytes: Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(pixels)),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  };
}
