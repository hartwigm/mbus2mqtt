// Decoder for ZENNER/Minol LoRaWAN water meters (e.g. Minolas B.One, Minomess).
//
// Each uplink starts with one byte: high nibble = packet type (SP<n>), low
// nibble = subtype. Observed on BT6 (Minolas B.One, 2026-11):
//   11 9f210000                         SP1.1  day value, uint32 LE, liters
//   92 2520020202000110000555516b030000 SP9.2  static device info (kept raw)
//   93 0111248970496a011638130000000000 SP9.3  identification: BCD serial LE
//                                              (70892411), manufacturer code
//                                              (0x6a49 = "ZRI"), version, medium
// Unknown packets are reported raw (hex) so nothing is silently lost.

export interface ZennerDecoded {
  packet: string;            // e.g. "SP1.1"
  volume_m3?: number;        // meter reading (SP1)
  serial?: string;           // meter serial number from SP9.3 (BCD)
  manufacturer?: string;     // M-Bus manufacturer code, e.g. "ZRI"
  medium_code?: number;      // M-Bus medium byte (0x16 = cold water)
  raw: string;               // full payload as hex
}

function manufacturerCode(v: number): string {
  return String.fromCharCode(((v >> 10) & 0x1f) + 64, ((v >> 5) & 0x1f) + 64, (v & 0x1f) + 64);
}

function bcdLE(buf: Buffer): string {
  return Array.from(buf).reverse().map(b => b.toString(16).padStart(2, '0')).join('');
}

export function decodeZenner(buf: Buffer): ZennerDecoded {
  const raw = buf.toString('hex');
  if (buf.length === 0) return { packet: 'empty', raw };

  const type = buf[0] >> 4;
  const sub = buf[0] & 0x0f;
  const out: ZennerDecoded = { packet: `SP${type}.${sub}`, raw };

  if (type === 1 && buf.length >= 5) {
    out.volume_m3 = buf.readUInt32LE(1) / 1000;
  } else if (type === 9 && sub === 3 && buf.length >= 9) {
    out.serial = bcdLE(buf.subarray(2, 6));
    out.manufacturer = manufacturerCode(buf.readUInt16LE(6));
    if (buf.length >= 10) out.medium_code = buf[9];
  }
  return out;
}
