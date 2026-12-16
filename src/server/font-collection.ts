/** Extract a complete sfnt face, not a glyph subset (which loses browser cmap/layout). */
export function standaloneFont(bytes: Buffer, faceIndex = 0): Buffer {
  if (bytes.toString("ascii", 0, 4) !== "ttcf") {
    if (faceIndex !== 0) throw new Error("Font face does not exist");
    return bytes;
  }
  if (bytes.length < 12) throw new Error("Invalid font collection");
  const count = bytes.readUInt32BE(8);
  if (count > 4096 || faceIndex < 0 || faceIndex >= count || 12 + count * 4 > bytes.length) throw new Error("Invalid font collection face");
  const directory = bytes.readUInt32BE(12 + faceIndex * 4);
  if (directory + 12 > bytes.length) throw new Error("Invalid font directory");
  const tableCount = bytes.readUInt16BE(directory + 4);
  if (!tableCount || tableCount > 256 || directory + 12 + tableCount * 16 > bytes.length) throw new Error("Invalid font tables");
  const tables = Array.from({ length: tableCount }, (_, index) => {
    const record = directory + 12 + index * 16;
    const tag = bytes.toString("ascii", record, record + 4);
    const offset = bytes.readUInt32BE(record + 8);
    const length = bytes.readUInt32BE(record + 12);
    if (offset + length > bytes.length) throw new Error("Font table exceeds collection");
    return { tag, offset, length };
  }).filter((table) => table.tag !== "DSIG").sort((a, b) => a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0);
  const align = (n: number) => Math.ceil(n / 4) * 4;
  const output = Buffer.alloc(12 + tables.length * 16 + tables.reduce((n, table) => n + align(table.length), 0));
  bytes.copy(output, 0, directory, directory + 4);
  const exponent = Math.floor(Math.log2(tables.length));
  output.writeUInt16BE(tables.length, 4);
  output.writeUInt16BE(2 ** exponent * 16, 6);
  output.writeUInt16BE(exponent, 8);
  output.writeUInt16BE(tables.length * 16 - 2 ** exponent * 16, 10);
  let offset = 12 + tables.length * 16;
  let headOffset: number | undefined;
  const checksum = (data: Buffer) => {
    let sum = 0;
    for (let index = 0; index < data.length; index += 4) sum = (sum + data.readUInt32BE(index)) >>> 0;
    return sum;
  };
  tables.forEach((table, index) => {
    const record = 12 + index * 16;
    output.write(table.tag, record, 4, "ascii");
    output.writeUInt32BE(offset, record + 8);
    output.writeUInt32BE(table.length, record + 12);
    bytes.copy(output, offset, table.offset, table.offset + table.length);
    if (table.tag === "head") {
      if (table.length < 12) throw new Error("Invalid font head");
      headOffset = offset;
      output.writeUInt32BE(0, offset + 8);
    }
    output.writeUInt32BE(checksum(output.subarray(offset, offset + align(table.length))), record + 4);
    offset += align(table.length);
  });
  if (headOffset !== undefined) output.writeUInt32BE((0xb1b0afba - checksum(output)) >>> 0, headOffset + 8);
  return output;
}
