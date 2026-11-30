import JSZip from "jszip";
import { SaxesParser, type SaxesTagPlain } from "saxes";
import {
  assertSpreadsheetArchiveLimits,
  MAX_SPREADSHEET_UNCOMPRESSED_BYTES,
  SpreadsheetLimitError,
} from "@/server/spreadsheetLimits";

const MAX_MODEL_ELEMENTS = 250_000;
const MAX_MERGES = 2_000;
const MAX_EXCEL_ROWS = 1_048_576;
const MAX_EXCEL_COLUMNS = 16_384;
const MAX_XML_DEPTH = 128;
const XLSX_METADATA_XML =
  /\.(?:xml|rels|vml)$|xl\/(?:comments\d+\.xml|tables\/table\d+\.xml|theme\/[a-zA-Z0-9]+\.xml|drawings\/(?:[a-zA-Z0-9]+\.xml|vmlDrawing\d+\.vml|_rels\/[a-zA-Z0-9]+\.xml\.rels)|worksheets\/_rels\/sheet\d+\.xml\.rels)/;

type CellText = { bytes: number; richTextRuns: number };

const EMPTY_TEXT = { bytes: 0, richTextRuns: 0 };

function invalidModel(): never {
  throw new SpreadsheetLimitError("Не удалось прочитать структуру книги XLSX", 400);
}

function modelTooLarge(): never {
  throw new SpreadsheetLimitError(
    "Книга Excel слишком большая для импорта. Разделите её на части",
    413
  );
}

function readIndex(value: string | undefined, max: number): number {
  if (!value || !/^\d+$/.test(value)) {
    return invalidModel();
  }
  const index = Number(value);
  if (index < 1) {
    return invalidModel();
  }
  if (index > max) {
    return modelTooLarge();
  }
  return index;
}

function readCellAddress(value: string | undefined) {
  const address = /^\$?([A-Z]{1,3})\$?([0-9]+)$/.exec(value ?? "");
  if (!address) {
    return invalidModel();
  }
  let column = 0;
  for (const letter of address[1]) {
    column = column * 26 + letter.charCodeAt(0) - 64;
  }
  if (column > MAX_EXCEL_COLUMNS) {
    return modelTooLarge();
  }
  return { column, row: readIndex(address[2], MAX_EXCEL_ROWS) };
}

function readRange(value: string | undefined) {
  const [startValue, endValue, extra] = (value ?? "").split(":");
  if (endValue === "" || extra !== undefined) {
    return invalidModel();
  }
  const start = readCellAddress(startValue);
  const end = endValue === undefined ? start : readCellAddress(endValue);
  return {
    rows: Math.max(start.row, end.row),
    columns: Math.max(start.column, end.column),
    cells: (Math.abs(start.row - end.row) + 1) * (Math.abs(start.column - end.column) + 1),
    master: `${Math.min(start.row, end.row)}:${Math.min(start.column, end.column)}`,
  };
}

function countNamedRangeCells(value: string, addElements: (count: number) => void) {
  // Match ExcelJS's handling of commas in quoted sheet names.
  let quotedPrefix: string | undefined;
  for (const piece of value.split(",")) {
    if (!piece) {
      continue;
    }
    const quotes = piece.match(/'/g)?.length ?? 0;
    const isComplete = quotes % 2 === (quotedPrefix === undefined ? 0 : 1);
    if (!isComplete) {
      quotedPrefix = `${quotedPrefix ?? ""}${piece},`;
      continue;
    }
    const range = `${quotedPrefix ?? ""}${piece}`;
    quotedPrefix = undefined;
    const separator = range.lastIndexOf("!");
    const address = range.slice(separator + 1).trim();
    if (!/\$\w+\$\d+/.test(address)) {
      continue;
    }
    if (separator >= 0 && !/^(?:'(?:(?:[^']|'')*)'|[^'^ !]+)$/.test(range.slice(0, separator))) {
      invalidModel();
    }
    addElements(address.includes(":") ? readRange(address).cells : 1);
  }
}

function createXmlParser(
  onOpenTag: (tag: SaxesTagPlain) => void,
  onCloseTag?: (tag: SaxesTagPlain) => void
) {
  const parser = new SaxesParser();
  let depth = 0;
  parser.on("doctype", invalidModel);
  parser.on("opentag", (tag) => {
    depth += 1;
    if (depth > MAX_XML_DEPTH) {
      modelTooLarge();
    }
    onOpenTag(tag);
  });
  parser.on("closetag", (tag) => {
    depth -= 1;
    onCloseTag?.(tag);
  });
  return parser;
}

function checkWorkbookXml(xml: string, addElements: (count: number) => void): void {
  let nameParts: string[] | undefined;
  let highestSheetId = 0;
  const sheetIds = new Set<string>();
  const sheetNames = new Set<string>();
  const parser = createXmlParser(
    ({ name, attributes }) => {
      addElements(1);
      if (nameParts) {
        invalidModel();
      }
      if (name === "sheet") {
        const sheetId = String(attributes.sheetId);
        const sheetName = String(attributes.name);
        if (sheetIds.has(sheetId) || sheetNames.has(sheetName)) {
          invalidModel();
        }
        sheetIds.add(sheetId);
        sheetNames.add(sheetName);
        highestSheetId = Math.max(
          highestSheetId,
          readIndex(attributes.sheetId, MAX_MODEL_ELEMENTS)
        );
      }
      if (
        name === "definedName" &&
        attributes.name !== "_xlnm.Print_Area" &&
        attributes.name !== "_xlnm.Print_Titles"
      ) {
        nameParts = [];
      }
    },
    ({ name }) => {
      if (name === "definedName" && nameParts) {
        countNamedRangeCells(nameParts.join(""), addElements);
        nameParts = undefined;
      }
    }
  );
  parser.on("text", (text) => {
    nameParts?.push(text);
  });
  parser.write(xml).close();
  addElements(highestSheetId);
}

function readSharedStringSizes(xml: string, addElements: (count: number) => void): CellText[] {
  const strings: CellText[] = [];
  let current: CellText | undefined;
  const parser = createXmlParser(
    ({ name }) => {
      addElements(1);
      if (name === "si") {
        if (current) {
          invalidModel();
        }
        current = { ...EMPTY_TEXT };
      } else if (name === "r" && current) {
        current.richTextRuns += 1;
      }
    },
    ({ name }) => {
      if (name === "si" && current) {
        strings.push(current);
        current = undefined;
      }
    }
  );
  parser.on("text", (text) => {
    if (current) {
      current.bytes += Buffer.byteLength(text);
    }
  });
  parser.write(xml).close();
  return strings;
}

function checkWorksheetXml(
  xml: string,
  sharedStrings: CellText[],
  addElements: (count: number) => void,
  addMerge: () => void,
  addText: (value: CellText, repetitions?: number) => void
): void {
  let highestRow = 0;
  let highestColumn = 0;
  let currentRow = 0;
  let cell: (CellText & { key: string; sharedIndex?: string }) | undefined;
  let readingValue = false;
  const cellText = new Map<string, CellText>();
  const merges: Array<ReturnType<typeof readRange>> = [];
  const parser = createXmlParser(
    ({ name, attributes }) => {
      switch (name) {
        case "row": {
          addElements(1);
          currentRow = readIndex(attributes.r, MAX_EXCEL_ROWS);
          highestRow = Math.max(highestRow, currentRow);
          break;
        }
        case "c": {
          addElements(1);
          const address = readCellAddress(attributes.r);
          if (cell || address.row !== currentRow) {
            invalidModel();
          }
          highestColumn = Math.max(highestColumn, address.column);
          cell = {
            ...EMPTY_TEXT,
            key: `${currentRow}:${address.column}`,
            ...(attributes.t === "s" ? { sharedIndex: "" } : {}),
          };
          break;
        }
        case "col": {
          const start = readIndex(attributes.min, MAX_EXCEL_COLUMNS);
          const end = readIndex(attributes.max, MAX_EXCEL_COLUMNS);
          if (end < start) {
            invalidModel();
          }
          addElements(1);
          highestColumn = Math.max(highestColumn, end);
          break;
        }
        case "mergeCell": {
          addMerge();
          const range = readRange(attributes.ref);
          addElements(range.cells);
          highestRow = Math.max(highestRow, range.rows);
          highestColumn = Math.max(highestColumn, range.columns);
          merges.push(range);
          break;
        }
        case "r":
          if (cell) {
            cell.richTextRuns += 1;
          }
          break;
        case "t":
        case "v":
          readingValue = Boolean(cell);
          break;
        case "f":
        case "is":
          break;
        default:
          addElements(1);
      }
    },
    ({ name }) => {
      if (name === "row") {
        currentRow = 0;
      }
      if (name === "v" || name === "t") {
        readingValue = false;
      }
      if (name === "c" && cell) {
        const { sharedIndex, key, bytes, richTextRuns } = cell;
        let value = { bytes, richTextRuns };
        if (sharedIndex) {
          if (!/^\s*\d+\s*$/.test(sharedIndex)) {
            invalidModel();
          }
          value = sharedStrings[Number(sharedIndex)] ?? invalidModel();
        }
        addText(value);
        if (value.bytes || value.richTextRuns) {
          cellText.set(key, value);
        }
        cell = undefined;
        readingValue = false;
      }
    }
  );
  parser.on("text", (text) => {
    if (!cell || !readingValue) {
      return;
    }
    if (cell.sharedIndex !== undefined) {
      cell.sharedIndex += text;
      if (cell.sharedIndex.length > 32) {
        invalidModel();
      }
    } else {
      cell.bytes += Buffer.byteLength(text);
    }
  });
  parser.write(xml).close();
  // ExcelJS may allocate columns and iterate sparse rows up to the largest coordinates.
  addElements(highestRow + highestColumn);
  for (const range of merges) {
    const value = cellText.get(range.master);
    if (value) {
      addText(value, range.cells - 1);
    }
  }
}

export async function assertSpreadsheetImportLimits(bytes: Buffer): Promise<void> {
  assertSpreadsheetArchiveLimits(bytes);

  let modelElements = 0;
  let merges = 0;
  let textBytes = 0;
  const addElements = (count: number) => {
    modelElements += count;
    if (modelElements > MAX_MODEL_ELEMENTS) {
      modelTooLarge();
    }
  };
  const addMerge = () => {
    merges += 1;
    if (merges > MAX_MERGES) {
      modelTooLarge();
    }
  };
  const addText = (value: CellText, repetitions = 1) => {
    textBytes += value.bytes * repetitions;
    if (textBytes > MAX_SPREADSHEET_UNCOMPRESSED_BYTES) {
      modelTooLarge();
    }
    addElements(value.richTextRuns * repetitions);
  };
  try {
    const archive = await JSZip.loadAsync(bytes);
    const entries = Object.values(archive.files)
      .filter((entry) => !entry.dir)
      .map((entry) => ({ entry, name: entry.name.replace(/^\//, "") }));
    const sharedStringEntry = entries.findLast(({ name }) => name === "xl/sharedStrings.xml");
    const sharedStrings = sharedStringEntry
      ? readSharedStringSizes(await sharedStringEntry.entry.async("string"), addElements)
      : [];

    for (const { entry, name } of entries) {
      if (name === "xl/workbook.xml") {
        checkWorkbookXml(await entry.async("string"), addElements);
      } else if (/xl\/worksheets\/sheet\d+\.xml/.test(name)) {
        checkWorksheetXml(
          await entry.async("string"),
          sharedStrings,
          addElements,
          addMerge,
          addText
        );
      } else if (
        entry !== sharedStringEntry?.entry &&
        !/xl\/media\/[a-zA-Z0-9]+\.[a-zA-Z0-9]{3,4}$/.test(name) &&
        XLSX_METADATA_XML.test(name)
      ) {
        createXmlParser(() => addElements(1))
          .write(await entry.async("string"))
          .close();
      }
    }
  } catch (error) {
    if (error instanceof SpreadsheetLimitError) {
      throw error;
    }
    invalidModel();
  }
}
