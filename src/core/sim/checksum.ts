const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK64 = 0xffffffffffffffffn;

/**
 * Chained FNV-1a 64-bit hash over the exact bytes of the simulation state.
 * WASM floats are IEEE-754-deterministic, so equal runs produce equal digests
 * across browsers and Node. This is the replay/CI determinism witness.
 */
export class Fnv1a64 {
  private h = FNV_OFFSET;

  updateBytes(bytes: Uint8Array): void {
    let h = this.h;
    for (let i = 0; i < bytes.length; i++) {
      h ^= BigInt(bytes[i]);
      h = (h * FNV_PRIME) & MASK64;
    }
    this.h = h;
  }

  updateF64(view: Float64Array): void {
    this.updateBytes(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  }

  digest(): string {
    return this.h.toString(16).padStart(16, '0');
  }
}
