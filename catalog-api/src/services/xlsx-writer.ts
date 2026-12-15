import { deflateRawSync } from "node:zlib";

/**
 * I-11: a small .xlsx writer with several sheets, without dependencies. Text goes as inline strings, so a value that begins with «=» is
 * text and never a formula. The reader of the panel (lib/product-import) accepts exactly this kind of file.
 */
export type CellStyle = "general" | "text" | "number" | "header" | "title" | "wrap" | "example" | "exampleNumber";
export type Cell = string | number | null | { value: string | number; style: CellStyle };
export type SheetColumn = { width: number; style?: CellStyle };
export type Sheet = { name: string; rows: Cell[][]; columns?: SheetColumn[]; freeze?: boolean; /** A list of options of a column, from the second row on. */ lists?: { column: number; options: string[] }[] };

const STYLES: CellStyle[] = ["general", "text", "number", "header", "title", "wrap", "example", "exampleNumber"];
const styleId = (style: CellStyle) => STYLES.indexOf(style);
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
// eslint-disable-next-line no-control-regex -- control characters are not valid in XML.
const xml = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "").replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "")
  .replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]!);
/** 0 → A, 26 → AA. */
export function columnName(index: number) {
  let name = "";
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) name = String.fromCharCode(65 + (rest - 1) % 26) + name;
  return name;
}

const CRC = Uint32Array.from({ length: 256 }, (_, index) => { let crc = index; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1; return crc >>> 0; });
function crc32(bytes: Buffer) { let crc = 0xffffffff; for (const byte of bytes) crc = (crc >>> 8) ^ CRC[(crc ^ byte) & 255]!; return (crc ^ 0xffffffff) >>> 0; }
function zip(files: [string, string][]) {
  const local: Buffer[] = [], directory: Buffer[] = []; let offset = 0;
  for (const [name, content] of files) {
    const filename = Buffer.from(name), raw = Buffer.from(content), data = deflateRawSync(raw), checksum = crc32(raw);
    const common = Buffer.alloc(26); // Version 2.0, UTF-8 names, deflate, 1 January 1980: the same content gives the same bytes.
    common.writeUInt16LE(20, 0); common.writeUInt16LE(0x0800, 2); common.writeUInt16LE(8, 4); common.writeUInt16LE(0x21, 8); common.writeUInt32LE(checksum, 10); common.writeUInt32LE(data.length, 14); common.writeUInt32LE(raw.length, 18); common.writeUInt16LE(filename.length, 22);
    const header = Buffer.alloc(4); header.writeUInt32LE(0x04034b50);
    const start = Buffer.alloc(6); start.writeUInt32LE(0x02014b50); start.writeUInt16LE(20, 4);
    const end = Buffer.alloc(14); end.writeUInt32LE(offset, 10);
    local.push(header, common, filename, data); directory.push(start, common, end, filename); offset += 30 + filename.length + data.length;
  }
  const size = directory.reduce((sum, entry) => sum + entry.length, 0), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...directory, end]);
}

function cellXml(cell: Cell, at: string, column: CellStyle | undefined) {
  if (cell === null || cell === "") return "";
  const { value, style } = typeof cell === "object" ? cell : { value: cell, style: column ?? (typeof cell === "number" ? "number" : "text") };
  return typeof value === "number" ? `<c r="${at}" s="${styleId(style)}"><v>${value}</v></c>` : `<c r="${at}" s="${styleId(style)}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
}
function sheetXml(sheet: Sheet) {
  const columns = sheet.columns ?? [];
  const rows = sheet.rows.map((row, index) => { const cells = row.map((cell, column) => cellXml(cell, `${columnName(column)}${index + 1}`, columns[column]?.style)).join(""); return cells ? `<row r="${index + 1}">${cells}</row>` : ""; }).join("");
  const lists = sheet.lists?.length ? `<dataValidations count="${sheet.lists.length}">${sheet.lists.map(list => `<dataValidation type="list" allowBlank="1" showErrorMessage="0" sqref="${columnName(list.column)}2:${columnName(list.column)}2001"><formula1>${xml(`"${list.options.join(",")}"`)}</formula1></dataValidation>`).join("")}</dataValidations>` : "";
  return `${HEAD}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0">${sheet.freeze ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : ""}</sheetView></sheetViews>`
    + (columns.length ? `<cols>${columns.map((column, index) => `<col min="${index + 1}" max="${index + 1}" width="${column.width}"${column.style ? ` style="${styleId(column.style)}"` : ""} customWidth="1"/>`).join("")}</cols>` : "")
    + `<sheetData>${rows}</sheetData>${lists}</worksheet>`;
}
const FONT = '<name val="Calibri"/><family val="2"/>', ALIGN = '<alignment vertical="top" wrapText="1"/>', BOX = ' borderId="1" applyBorder="1"';
const xf = (format: number, font: number, fill: number, rest = ' borderId="0"', align = "") => `<xf numFmtId="${format}" fontId="${font}" fillId="${fill}"${rest} xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"${align ? ' applyAlignment="1"' : ""}>${align}</xf>`;
const side = (name: string) => `<${name} style="thin"><color rgb="FFC9D5EA"/></${name}>`;
// In the order of STYLES. 49 = text; 3 = thousands without decimals.
const STYLES_XML = `${HEAD}<styleSheet xmlns="${MAIN}"><fonts count="3"><font><sz val="11"/>${FONT}</font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/>${FONT}</font><font><b/><sz val="14"/><color rgb="FF011C4F"/>${FONT}</font></fonts>`
  + `<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0450E5"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF4FF"/></patternFill></fill></fills>`
  + `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${side("left")}${side("right")}${side("top")}${side("bottom")}<diagonal/></border></borders>`
  + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${STYLES.length}">`
  + xf(0, 0, 0) + xf(49, 0, 0) + xf(3, 0, 0) + xf(49, 1, 2, ' borderId="0"', '<alignment vertical="center" wrapText="1"/>') + xf(49, 2, 0) + xf(49, 0, 0, ' borderId="0"', ALIGN) + xf(49, 0, 3, BOX, ALIGN) + xf(3, 0, 3, BOX, ALIGN)
  + `</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

export function writeXlsx(sheets: Sheet[]) {
  const type = (name: string) => `application/vnd.openxmlformats-officedocument.spreadsheetml.${name}+xml`;
  return zip([
    ["[Content_Types].xml", `${HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type("sheet.main")}"/><Override PartName="/xl/styles.xml" ContentType="${type("styles")}"/>${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${type("worksheet")}"/>`).join("")}</Types>`],
    ["_rels/.rels", `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${sheets.map((sheet, index) => `<sheet name="${xml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `${HEAD}<Relationships xmlns="${PACKAGE}/relationships">${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", STYLES_XML],
    ...sheets.map((sheet, index): [string, string] => [`xl/worksheets/sheet${index + 1}.xml`, sheetXml(sheet)]),
  ]);
}
