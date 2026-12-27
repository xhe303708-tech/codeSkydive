// Minimal raw-RGBA canvas helper for the synthetic grounding generator.
// No external dependencies: pixels live in a plain Uint8Array, channel order RGBA.
// Coordinates are integers; out-of-range writes are clipped silently.

export class RgbaBuffer {
  constructor(width, height, bg = [240, 240, 240, 255]) {
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
    this.data = new Uint8Array(this.width * this.height * 4);
    this.fillRect(0, 0, this.width, this.height, bg);
  }

  idx(x, y) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return -1;
    return (y * this.width + x) * 4;
  }

  set(x, y, color) {
    const i = this.idx(Math.round(x), Math.round(y));
    if (i < 0) return;
    const [r, g, b, a = 255] = color;
    // Source-over blend over the existing pixel.
    if (a >= 255) {
      this.data[i] = r; this.data[i + 1] = g; this.data[i + 2] = b; this.data[i + 3] = 255;
      return;
    }
    const ia = this.data[i + 3];
    const oa = a / 255;
    const oia = ia / 255;
    const outA = oa + oia * (1 - oa);
    if (outA <= 0) return;
    this.data[i] = Math.round((r * oa + this.data[i] * oia * (1 - oa)) / outA);
    this.data[i + 1] = Math.round((g * oa + this.data[i + 1] * oia * (1 - oa)) / outA);
    this.data[i + 2] = Math.round((b * oa + this.data[i + 2] * oia * (1 - oa)) / outA);
    this.data[i + 3] = Math.round(outA * 255);
  }

  fillRect(x, y, w, h, color) {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) this.set(xx, yy, color);
    }
  }

  // Filled rounded rectangle. `radius` is corner radius in pixels.
  roundedRect(x, y, w, h, radius, color) {
    const r = Math.min(radius, w / 2, h / 2);
    this.fillRect(x + r, y, w - r * 2, h, color);
    this.fillRect(x, y + r, w, h - r * 2, color);
    const x0 = x + r, y0 = y + r;
    for (let dy = -r; dy < r; dy++) {
      const dx = Math.floor(Math.sqrt(r * r - dy * dy));
      this.fillRect(x0 - dx, y0 + dy, dx, 1, color);
      this.fillRect(x0 + dx, y0 + dy, dx, 1, color);
    }
  }

  // Filled rounded rectangle with a 1 px border: paint a slightly larger rounded
  // rect in the border color, then the fill rect on top.
  borderedRect(x, y, w, h, radius, borderColor, fillColor) {
    this.roundedRect(x - 1, y - 1, w + 2, h + 2, radius, borderColor);
    this.roundedRect(x, y, w, h, radius, fillColor);
  }

  // 1 px icon glyph: filled square/dot marker when no font glyph exists.
  dot(x, y, size, color) {
    this.fillRect(x, y, size, size, color);
  }
}

// Parse "#rrggbb" or "#rrggbbaa" into an [r,g,b,a] array.
export function hex(color) {
  let c = color.replace("#", "");
  if (c.length === 3) c = c.split("").map((ch) => ch + ch).join("");
  const r = parseInt(c.slice(0, 2), 16);
  const g = parseInt(c.slice(2, 4), 16);
  const b = parseInt(c.slice(4, 6), 16);
  const a = c.length >= 8 ? parseInt(c.slice(6, 8), 16) : 255;
  return [r, g, b, a];
}
