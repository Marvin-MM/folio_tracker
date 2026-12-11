import { deflateRawSync } from "node:zlib";

export type XlsxCellInput =
  | string
  | number
  | null
  | undefined
  | {
      type: "string";
      value: string;
      style?: number;
    }
  | {
      type: "number";
      value: number;
      style?: number;
    }
  | {
      type: "formula";
      formula: string;
      cachedValue?: number | string;
      style?: number;
    };

export interface XlsxChartSeriesSpec {
  name: string;
  /** Worksheet-qualified range, e.g. `'Overview'!$B$12:$B$18` */
  valuesRef: string;
  /** 6-char hex RGB without `#`, e.g. `2E6B4E` */
  colorHex: string;
}

export interface XlsxChartSpec {
  kind: "col" | "bar" | "line";
  title: string;
  /** Worksheet-qualified category range, e.g. `'Overview'!$A$12:$A$18` */
  categoriesRef: string;
  series: XlsxChartSeriesSpec[];
  /** Zero-based anchor coordinates on the sheet */
  anchor: {
    fromCol: number;
    fromRow: number;
    toCol: number;
    toRow: number;
  };
  /** Optional percentage number format on value axis */
  percentAxis?: boolean;
  /** Show legend (default false for single-series charts) */
  showLegend?: boolean;
}

export interface XlsxSheetSpec {
  name: string;
  rows: XlsxCellInput[][];
  colWidths?: number[];
  rowHeights?: Record<number, number>;
  freezePane?: { col: number; row: number };
  charts?: XlsxChartSpec[];
}

export interface XlsxWorkbookSpec {
  creator?: string;
  sheets: XlsxSheetSpec[];
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
    // Strip invalid XML 1.0 control characters while preserving \t, \n, \r
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

/** Converts 0-based column index to Excel letters (0 -> A, 25 -> Z, 26 -> AA). */
export function toExcelCol(colIndex: number): string {
  let n = colIndex + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Formats a single cell ref like `B2` (1-based row, 0-based col). */
export function toExcelRef(colIndex: number, rowNumber1Based: number): string {
  return `${toExcelCol(colIndex)}${rowNumber1Based}`;
}

/** Quotes a sheet name for Excel formula/chart references (`'Jan 2026'`). */
export function quoteSheetName(name: string): string {
  return `'${name.replaceAll("'", "''")}'`;
}

/** Sanitizes an Excel worksheet name (<= 31 chars, no forbidden characters). */
export function sanitizeSheetName(raw: string, used: Set<string>): string {
  const cleaned = raw
    .replace(/[\[\]\*\?:/\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^'+|'+$/g, "");
  const base = (cleaned || "Sheet").slice(0, 31);
  if (!used.has(base.toLowerCase())) {
    used.add(base.toLowerCase());
    return base;
  }
  for (let n = 2; n < 999; n++) {
    const suffix = ` (${n})`;
    const candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
  const fallback = `Sheet ${used.size + 1}`;
  used.add(fallback.toLowerCase());
  return fallback;
}

/**
 * Editorial Warm Paper / Carbon Ink stylesheet for Folio Excel exports:
 *  0: Default body
 *  1: Sheet Title (13pt bold, Warm Paper fill)
 *  2: Section Header (10pt bold, Warm Paper fill, bottom rule)
 *  3: Table Header (9.5pt bold, Paper Tint fill, centered, wrap, border)
 *  4: Habit Done ✔ (sage green text + soft sage fill, centered, border)
 *  5: Habit Missed ✗ (terracotta text + soft terracotta fill, centered, border)
 *  6: Habit Skipped ⚠ (amber text + soft amber fill, centered, border)
 *  7: Empty Day Cell (centered, hairline border)
 *  8: Habit / Text Cell (left-aligned, wrap, hairline border)
 *  9: Integer Metric Cell (right-aligned, #,##0, hairline border)
 * 10: Percentage Metric Cell (right-aligned, 0.0%, hairline border)
 * 11: Summary Row Label (bold, Warm Paper fill, top rule)
 * 12: Summary Row Integer (bold, Warm Paper fill, centered, top rule)
 * 13: Summary Row Percent (bold, Warm Paper fill, centered, 0%, top rule)
 * 14: Muted Caption (9pt muted ink)
 */
function buildStylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="0.0%"/>
    <numFmt numFmtId="165" formatCode="#,##0"/>
  </numFmts>
  <fonts count="8">
    <font><sz val="10"/><color rgb="FF171614"/><name val="Calibri"/></font>
    <font><b/><sz val="13"/><color rgb="FF171614"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF171614"/><name val="Calibri"/></font>
    <font><b/><sz val="9"/><color rgb="FF171614"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF2E6B4E"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFA84438"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF9A6B16"/><name val="Calibri"/></font>
    <font><sz val="9"/><color rgb="FF6E6B64"/><name val="Calibri"/></font>
  </fonts>
  <fills count="7">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF4F2EC"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEFECE4"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE7F2EC"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8EAE8"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFAF3E3"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="4">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFE2DFD7"/></left>
      <right style="thin"><color rgb="FFE2DFD7"/></right>
      <top style="thin"><color rgb="FFE2DFD7"/></top>
      <bottom style="thin"><color rgb="FFE2DFD7"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left/><right/><top/>
      <bottom style="medium"><color rgb="FFC8C4BA"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left style="thin"><color rgb="FFE2DFD7"/></left>
      <right style="thin"><color rgb="FFE2DFD7"/></right>
      <top style="medium"><color rgb="FFC8C4BA"/></top>
      <bottom style="thin"><color rgb="FFE2DFD7"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="15">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="4" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="5" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="6" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="164" fontId="2" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="3" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="165" fontId="2" fillId="2" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="9" fontId="2" fillId="2" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="7" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
</styleSheet>`;
}

function renderCellXml(
  cell: XlsxCellInput,
  colIndex: number,
  rowNumber: number
): string {
  if (cell === null || cell === undefined) return "";
  const ref = toExcelRef(colIndex, rowNumber);

  if (typeof cell === "string") {
    if (cell === "") return "";
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`;
  }

  if (typeof cell === "number") {
    if (!Number.isFinite(cell)) return "";
    return `<c r="${ref}"><v>${cell}</v></c>`;
  }

  const styleAttr = cell.style !== undefined ? ` s="${cell.style}"` : "";

  if (cell.type === "string") {
    if (cell.value === "" && cell.style === undefined) return "";
    if (cell.value === "") {
      return `<c r="${ref}"${styleAttr}/>`;
    }
    return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.value)}</t></is></c>`;
  }

  if (cell.type === "number") {
    if (!Number.isFinite(cell.value)) {
      return cell.style !== undefined ? `<c r="${ref}"${styleAttr}/>` : "";
    }
    return `<c r="${ref}"${styleAttr}><v>${cell.value}</v></c>`;
  }

  // Formula cell with optional cached value
  const formulaBody = `<f>${escapeXml(cell.formula)}</f>`;
  if (cell.cachedValue === undefined) {
    return `<c r="${ref}"${styleAttr}>${formulaBody}</c>`;
  }
  if (typeof cell.cachedValue === "string") {
    return `<c r="${ref}"${styleAttr} t="str">${formulaBody}<v>${escapeXml(cell.cachedValue)}</v></c>`;
  }
  return `<c r="${ref}"${styleAttr}>${formulaBody}<v>${Number.isFinite(cell.cachedValue) ? cell.cachedValue : 0}</v></c>`;
}

function buildWorksheetXml(
  sheet: XlsxSheetSpec,
  drawingRelId: string | null
): string {
  const sheetViewsXml = sheet.freezePane
    ? `<sheetViews><sheetView workbookViewId="0"><pane xSplit="${sheet.freezePane.col}" ySplit="${sheet.freezePane.row}" topLeftCell="${toExcelRef(sheet.freezePane.col, sheet.freezePane.row + 1)}" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>`
    : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;

  const colsXml =
    sheet.colWidths && sheet.colWidths.length > 0
      ? `<cols>${sheet.colWidths
          .map(
            (width, idx) =>
              `<col min="${idx + 1}" max="${idx + 1}" width="${width}" customWidth="1"/>`
          )
          .join("")}</cols>`
      : "";

  const rowsXml = sheet.rows
    .map((row, rowIdx) => {
      const rowNum = rowIdx + 1;
      const cells = row
        .map((cell, colIdx) => renderCellXml(cell, colIdx, rowNum))
        .filter(Boolean)
        .join("");
      const height = sheet.rowHeights?.[rowIdx];
      const htAttr = height ? ` ht="${height}" customHeight="1"` : "";
      if (!cells && !htAttr) return "";
      return `<row r="${rowNum}"${htAttr}>${cells}</row>`;
    })
    .filter(Boolean)
    .join("");

  const drawingXml = drawingRelId ? `<drawing r:id="${drawingRelId}"/>` : "";

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  ${sheetViewsXml}
  <sheetFormatPr defaultRowHeight="19"/>
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
  ${drawingXml}
</worksheet>`;
}

function buildChartXml(chart: XlsxChartSpec): string {
  const catAxId = 1001;
  const valAxId = 1002;
  const isBarOrCol = chart.kind === "bar" || chart.kind === "col";

  const seriesXml = chart.series
    .map((ser, idx) => {
      const spPr = isBarOrCol
        ? `<c:spPr><a:solidFill><a:srgbClr val="${ser.colorHex}"/></a:solidFill><a:ln><a:noFill/></a:ln></c:spPr>`
        : `<c:spPr><a:ln w="22225"><a:solidFill><a:srgbClr val="${ser.colorHex}"/></a:solidFill></a:ln></c:spPr>`;
      return `<c:ser>
        <c:idx val="${idx}"/>
        <c:order val="${idx}"/>
        <c:tx><c:v>${escapeXml(ser.name)}</c:v></c:tx>
        ${spPr}
        <c:cat><c:strRef><c:f>${escapeXml(chart.categoriesRef)}</c:f></c:strRef></c:cat>
        <c:val><c:numRef><c:f>${escapeXml(ser.valuesRef)}</c:f></c:numRef></c:val>
      </c:ser>`;
    })
    .join("");

  const plotBody = isBarOrCol
    ? `<c:barChart>
        <c:barDir val="${chart.kind}"/>
        <c:grouping val="clustered"/>
        <c:varyColors val="0"/>
        ${seriesXml}
        <c:gapWidth val="85"/>
        <c:axId val="${catAxId}"/>
        <c:axId val="${valAxId}"/>
      </c:barChart>`
    : `<c:lineChart>
        <c:grouping val="standard"/>
        <c:varyColors val="0"/>
        ${seriesXml}
        <c:smooth val="0"/>
        <c:axId val="${catAxId}"/>
        <c:axId val="${valAxId}"/>
      </c:lineChart>`;

  const catAxPos = chart.kind === "bar" ? "l" : "b";
  const valAxPos = chart.kind === "bar" ? "b" : "l";
  const valNumFmt = chart.percentAxis
    ? `<c:numFmt formatCode="0%" sourceLinked="0"/>`
    : `<c:numFmt formatCode="0" sourceLinked="0"/>`;
  const valScaling = chart.percentAxis
    ? `<c:scaling><c:orientation val="minMax"/><c:max val="1"/><c:min val="0"/></c:scaling>`
    : `<c:scaling><c:orientation val="minMax"/><c:min val="0"/></c:scaling>`;

  const legendXml = chart.showLegend
    ? `<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>`
    : "";

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <c:roundedCorners val="0"/>
  <c:chart>
    <c:title>
      <c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1100" b="1"><a:solidFill><a:srgbClr val="171614"/></a:solidFill></a:defRPr></a:pPr><a:r><a:rPr lang="en-US" sz="1100" b="1"><a:solidFill><a:srgbClr val="171614"/></a:solidFill></a:rPr><a:t>${escapeXml(chart.title)}</a:t></a:r></a:p></c:rich></c:tx>
      <c:overlay val="0"/>
    </c:title>
    <c:autoTitleDeleted val="0"/>
    <c:plotArea>
      <c:layout/>
      ${plotBody}
      <c:catAx>
        <c:axId val="${catAxId}"/>
        <c:scaling><c:orientation val="minMax"/></c:scaling>
        <c:delete val="0"/>
        <c:axPos val="${catAxPos}"/>
        <c:tickLblPos val="nextTo"/>
        <c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="D6D2C8"/></a:solidFill></a:ln></c:spPr>
        <c:crossAx val="${valAxId}"/>
        <c:crosses val="autoZero"/>
        <c:auto val="1"/>
        <c:lblAlgn val="ctr"/>
        <c:lblOffset val="100"/>
      </c:catAx>
      <c:valAx>
        <c:axId val="${valAxId}"/>
        ${valScaling}
        <c:delete val="0"/>
        <c:axPos val="${valAxPos}"/>
        <c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="ECE9E2"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>
        ${valNumFmt}
        <c:tickLblPos val="nextTo"/>
        <c:spPr><a:ln><a:noFill/></a:ln></c:spPr>
        <c:crossAx val="${catAxId}"/>
        <c:crosses val="autoZero"/>
        <c:crossBetween val="between"/>
      </c:valAx>
    </c:plotArea>
    ${legendXml}
    <c:plotVisOnly val="1"/>
    <c:dispBlanksAs val="gap"/>
  </c:chart>
  <c:spPr>
    <a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>
    <a:ln w="9525"><a:solidFill><a:srgbClr val="E2DFD7"/></a:solidFill></a:ln>
  </c:spPr>
</c:chartSpace>`;
}

function buildDrawingXml(
  charts: ReadonlyArray<{ spec: XlsxChartSpec; relId: string; objId: number }>
): string {
  const anchors = charts
    .map(
      ({ spec, relId, objId }) => `<xdr:twoCellAnchor>
    <xdr:from>
      <xdr:col>${spec.anchor.fromCol}</xdr:col>
      <xdr:colOff>0</xdr:colOff>
      <xdr:row>${spec.anchor.fromRow}</xdr:row>
      <xdr:rowOff>0</xdr:rowOff>
    </xdr:from>
    <xdr:to>
      <xdr:col>${spec.anchor.toCol}</xdr:col>
      <xdr:colOff>0</xdr:colOff>
      <xdr:row>${spec.anchor.toRow}</xdr:row>
      <xdr:rowOff>0</xdr:rowOff>
    </xdr:to>
    <xdr:graphicFrame macro="">
      <xdr:nvGraphicFramePr>
        <xdr:cNvPr id="${objId}" name="Chart ${objId}"/>
        <xdr:cNvGraphicFramePr/>
      </xdr:nvGraphicFramePr>
      <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
      <a:graphic>
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${relId}"/>
        </a:graphicData>
      </a:graphic>
    </xdr:graphicFrame>
    <xdr:clientData/>
  </xdr:twoCellAnchor>`
    )
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  ${anchors}
</xdr:wsDr>`;
}

interface ZipEntryInput {
  path: string;
  data: Uint8Array;
}

/**
 * Minimal standards-compliant ZIP writer (DEFLATE method 8 + CRC32 + EOCD).
 * Produces valid OOXML `.xlsx` archives with zero external dependencies.
 */
function buildZipArchive(entries: ZipEntryInput[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = new TextEncoder().encode(entry.path);
    const uncompressed = entry.data;
    const compressed = new Uint8Array(deflateRawSync(uncompressed));
    const checksum = crc32(uncompressed);

    // Local file header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed to extract (2.0)
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 8, true); // Compression method: DEFLATE
    lv.setUint16(10, 0, true); // Mod time
    lv.setUint16(12, 0x5421, true); // Mod date
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, compressed.length, true);
    lv.setUint32(22, uncompressed.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // Extra field length
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, compressed);

    // Central directory header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 8, true); // DEFLATE
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, compressed.length, true);
    cv.setUint32(24, uncompressed.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + compressed.length;
  }

  const centralSize = centralParts.reduce((acc, buf) => acc + buf.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // End of central directory signature
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLength = offset + centralSize + eocd.length;
  const output = new Uint8Array(totalLength);
  let pos = 0;
  for (const part of localParts) {
    output.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    output.set(part, pos);
    pos += part.length;
  }
  output.set(eocd, pos);
  return output;
}

/**
 * Generates a valid multi-sheet `.xlsx` OOXML workbook (with styles, frozen
 * panes, live Excel formulas with cached values, and native OOXML charts).
 */
export function buildXlsxWorkbook(spec: XlsxWorkbookSpec): Uint8Array {
  const encoder = new TextEncoder();
  const entries: ZipEntryInput[] = [];
  const addXml = (path: string, xml: string) => {
    entries.push({ path, data: encoder.encode(xml) });
  };

  const usedNames = new Set<string>();
  const normalizedSheets = (
    spec.sheets.length > 0 ? spec.sheets : [{ name: "Sheet1", rows: [] }]
  ).map((sheet) => ({
    ...sheet,
    name: sanitizeSheetName(sheet.name, usedNames),
  }));

  const contentTypeOverrides: string[] = [
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`,
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`,
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`,
    `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>`,
  ];

  const workbookSheetEntries: string[] = [];
  const workbookRelsEntries: string[] = [
    `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
  ];

  let chartCounter = 0;
  let drawingCounter = 0;

  normalizedSheets.forEach((sheet, idx) => {
    const sheetIndex = idx + 1;
    const sheetRelId = `rIdSheet${sheetIndex}`;
    const sheetPath = `xl/worksheets/sheet${sheetIndex}.xml`;

    workbookSheetEntries.push(
      `<sheet name="${escapeXml(sheet.name)}" sheetId="${sheetIndex}" r:id="${sheetRelId}"/>`
    );
    workbookRelsEntries.push(
      `<Relationship Id="${sheetRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sheetIndex}.xml"/>`
    );
    contentTypeOverrides.push(
      `<Override PartName="/${sheetPath}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    );

    const sheetCharts = sheet.charts ?? [];
    let drawingRelId: string | null = null;

    if (sheetCharts.length > 0) {
      drawingCounter += 1;
      const drawingId = drawingCounter;
      drawingRelId = "rIdDrawing1";

      const drawingRels: string[] = [];
      const chartBindings: Array<{
        spec: XlsxChartSpec;
        relId: string;
        objId: number;
      }> = [];

      sheetCharts.forEach((chartSpec, cIdx) => {
        chartCounter += 1;
        const chartNum = chartCounter;
        const relId = `rIdChart${cIdx + 1}`;
        const chartPath = `xl/charts/chart${chartNum}.xml`;
        addXml(chartPath, buildChartXml(chartSpec));
        contentTypeOverrides.push(
          `<Override PartName="/${chartPath}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`
        );
        drawingRels.push(
          `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${chartNum}.xml"/>`
        );
        chartBindings.push({
          spec: chartSpec,
          relId,
          objId: cIdx + 2,
        });
      });

      const drawingPath = `xl/drawings/drawing${drawingId}.xml`;
      addXml(drawingPath, buildDrawingXml(chartBindings));
      contentTypeOverrides.push(
        `<Override PartName="/${drawingPath}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`
      );
      addXml(
        `xl/drawings/_rels/drawing${drawingId}.xml.rels`,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${drawingRels.join("\n  ")}
</Relationships>`
      );

      addXml(
        `xl/worksheets/_rels/sheet${sheetIndex}.xml.rels`,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="${drawingRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${drawingId}.xml"/>
</Relationships>`
      );
    }

    addXml(sheetPath, buildWorksheetXml(sheet, drawingRelId));
  });

  addXml(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${contentTypeOverrides.join("\n  ")}
</Types>`
  );

  addXml(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`
  );

  addXml(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <bookViews><workbookView xWindow="0" yWindow="0" windowWidth="22000" windowHeight="14000"/></bookViews>
  <sheets>
    ${workbookSheetEntries.join("\n    ")}
  </sheets>
</workbook>`
  );

  addXml(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${workbookRelsEntries.join("\n  ")}
</Relationships>`
  );

  addXml("xl/styles.xml", buildStylesXml());

  const nowIso = new Date().toISOString();
  addXml(
    "docProps/core.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:creator>${escapeXml(spec.creator ?? "Folio")}</dc:creator>
  <dc:title>Folio Habit Tracker Export</dc:title>
  <dcterms:created xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified>
</cp:coreProperties>`
  );

  addXml(
    "docProps/app.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>Folio</Application>
</Properties>`
  );

  return buildZipArchive(entries);
}
