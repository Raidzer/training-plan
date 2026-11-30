import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import { parseDiaryWorkbook } from "@/server/diaryImportParser";
import { assertSpreadsheetImportLimits } from "@/server/spreadsheetModelLimits";

const SPREADSHEET_XML_NAMESPACE = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

function worksheetXml(content: string) {
  return `<worksheet xmlns="${SPREADSHEET_XML_NAMESPACE}">${content}</worksheet>`;
}

async function createWorkbookArchive(worksheets: string[], definedNames = "") {
  const workbook = new ExcelJS.Workbook();
  worksheets.forEach((_, index) => workbook.addWorksheet(`Лист ${index + 1}`));
  const archive = await JSZip.loadAsync(Buffer.from(await workbook.xlsx.writeBuffer()));
  worksheets.forEach((xml, index) => archive.file(`xl/worksheets/sheet${index + 1}.xml`, xml));
  if (definedNames) {
    const entry = archive.file("xl/workbook.xml");
    if (!entry) {
      throw new Error("В тестовой книге отсутствует xl/workbook.xml");
    }
    const workbookXml = await entry.async("string");
    archive.file(
      "xl/workbook.xml",
      workbookXml.replace("<calcPr", `<definedNames>${definedNames}</definedNames><calcPr`)
    );
  }
  return archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

describe("assertSpreadsheetImportLimits", () => {
  it("учитывает каждую ссылку на общий текст", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Дневник");
    const notes = Array<string>(10).fill("План".repeat(512));
    for (let row = 0; row < 1_280; row += 1) {
      sheet.addRow(notes);
    }

    const withinLimit = Buffer.from(await workbook.xlsx.writeBuffer());
    await expect(assertSpreadsheetImportLimits(withinLimit)).resolves.toBeUndefined();

    sheet.addRow(notes);
    const overLimit = Buffer.from(await workbook.xlsx.writeBuffer());
    const load = vi
      .spyOn(Object.getPrototypeOf(workbook.xlsx), "load")
      .mockResolvedValue(undefined);
    try {
      await expect(parseDiaryWorkbook(overLimit)).rejects.toMatchObject({ status: 413 });
      expect(load).not.toHaveBeenCalled();
    } finally {
      load.mockRestore();
    }
  });

  it("сохраняет именованные диапазоны листов с запятыми и апострофом в имени", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Zone, Bob's, Week");
    sheet.getCell("A1").value = "Бег";
    workbook.definedNames.add("'Zone, Bob''s, Week'!$A$1:$A$2", "TrainingRange");

    const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
    await expect(assertSpreadsheetImportLimits(bytes)).resolves.toBeUndefined();
  });

  it.each([2_000, 2_001])("проверяет лимит объединений для %i узких диапазонов", async (count) => {
    const ranges = Array.from({ length: count }, (_, index) => {
      const row = index + 1;
      return `<mergeCell ref="A${row}:B${row}"/>`;
    }).join("");
    const bytes = await createWorkbookArchive([
      worksheetXml(`<sheetData/><mergeCells count="${count}">${ranges}</mergeCells>`),
    ]);

    if (count === 2_000) {
      await expect(assertSpreadsheetImportLimits(bytes)).resolves.toBeUndefined();
    } else {
      await expect(assertSpreadsheetImportLimits(bytes)).rejects.toMatchObject({ status: 413 });
    }
  });

  it.each([
    { columns: 9_000, merge: "", allowed: true },
    { columns: 11_000, merge: "", allowed: false },
    { columns: 9_000, merge: "A1:AD100", allowed: false },
  ])(
    "суммирует именованные диапазоны, колонки и объединения всех листов ($columns, $merge)",
    async ({ columns, merge, allowed }) => {
      const definedNames = Array.from({ length: 23 }, (_, index) => {
        const sheet = (index % 2) + 1;
        return `<definedName name="TrainingRange${index}">'Лист ${sheet}'!$A$1:$J$1000</definedName>`;
      }).join("");
      const sheet = `<cols><col min="1" max="${columns}"/></cols><sheetData/>`;
      const merges = merge ? `<mergeCells count="1"><mergeCell ref="${merge}"/></mergeCells>` : "";
      const bytes = await createWorkbookArchive(
        [worksheetXml(sheet), worksheetXml(sheet + merges)],
        definedNames
      );

      if (allowed) {
        await expect(assertSpreadsheetImportLimits(bytes)).resolves.toBeUndefined();
      } else {
        await expect(assertSpreadsheetImportLimits(bytes)).rejects.toMatchObject({ status: 413 });
      }
    }
  );

  it("возвращает 400 для некорректного XML листа", async () => {
    const bytes = await createWorkbookArchive([worksheetXml("<sheetData>")]);

    await expect(assertSpreadsheetImportLimits(bytes)).rejects.toMatchObject({ status: 400 });
  });
});
