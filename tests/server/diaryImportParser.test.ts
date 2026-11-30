import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { parseDiaryWorkbook } from "@/server/diaryImportParser";
import { buildDateRange, formatDateWithDay } from "@/shared/utils/diaryUtils";

async function writeWorkbookBuffer(workbook: ExcelJS.Workbook): Promise<ArrayBuffer> {
  const buffer = await workbook.xlsx.writeBuffer();
  return buffer as ArrayBuffer;
}

function addDiaryHeader(sheet: ExcelJS.Worksheet) {
  sheet.addRow([
    "Дата",
    "Задание",
    "Результат",
    "Комментарий",
    "Оценка",
    "Сон(с момента закрывания глаз до момента открывания глаз)",
    "Вес(сразу после сна,сразу перед сном)",
    "Объём",
    "утр. пульс",
    "Сон",
    "Вес",
    "Массаж,баня",
    "Объём",
  ]);
}

describe("parseDiaryWorkbook", () => {
  it("принимает экспорт за десять лет с двумя тренировками на строку и недельными итогами", async () => {
    const workbook = new ExcelJS.Workbook();
    const personSheet = workbook.addWorksheet("Человек");
    personSheet.addRow(["Имя", "Дата рождения"]);
    personSheet.mergeCells("A3:G3");

    const sheet = workbook.addWorksheet("Дневник");
    sheet.columns = [
      { header: "Дата, время", width: 22 },
      { header: "Задание", width: 101.125 },
      { header: "Результат", width: 30 },
      { header: "Комментарий", width: 30 },
      { header: "Оценка", width: 14 },
      ...Array.from({ length: 4 }, () => ({ width: 1, hidden: true })),
      { header: "Сон", width: 10 },
      { header: "Вес", width: 14 },
      { header: "Восстановление", width: 20 },
      { header: "Объём", width: 12 },
    ];

    const task = "1) Лёгкий бег\n2) Темповый бег";
    const resultText = "1) 6 км за 36:00\n2) 10 км за 50:00";
    for (const date of buildDateRange("2016-01-01", "2025-12-31")) {
      const row = sheet.addRow([
        formatDateWithDay(date + "T12:00:00") + "\n07:30, 18:45",
        {
          richText: [
            { text: "1) Лёгкий бег", font: { bold: true } },
            { text: "\n2) Темповый бег" },
          ],
        },
        resultText,
        "1) Спокойно\n2) Ровный темп",
        "1) 8-8-8\n2) 9-8-8",
        "",
        "",
        "",
        "",
        "07:30",
        "70,1 / 69,8",
        "МФР",
        "16.00",
      ]);
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = { bottom: { style: "thin" } };
      });
      if (new Date(date).getUTCDay() === 0) {
        const summary = sheet.addRow([...Array<string>(12).fill(""), "112.00 км"]);
        summary.getCell(13).fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FF0070C0" },
        };
      }
    }
    expect(sheet.rowCount).toBe(4_176);

    const result = await parseDiaryWorkbook(await writeWorkbookBuffer(workbook));

    expect(result.sheetName).toBe("Дневник");
    expect(result.errors).toEqual([]);
    expect(result.rows).toHaveLength(3_653);
    expect(result.rows[0]).toMatchObject({
      date: "2016-01-01",
      sessionOrder: 1,
      taskText: task,
      resultText,
      distanceKm: 16,
    });
    expect(result.rows.at(-1)).toMatchObject({ date: "2025-12-31", sessionOrder: 1 });
  });

  it("сохраняет дату и порядок тренировок в строках с объединённой датой", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Дневник");
    addDiaryHeader(sheet);
    sheet.addRow(["02.02.2026", "Лёгкий бег"]);
    sheet.addRow(["", "Темповый бег"]);
    sheet.mergeCells("A2:A3");

    const result = await parseDiaryWorkbook(await writeWorkbookBuffer(workbook));

    expect(result.errors).toEqual([]);
    expect(
      result.rows.map(({ date, sessionOrder, taskText }) => ({ date, sessionOrder, taskText }))
    ).toEqual([
      { date: "2026-02-02", sessionOrder: 1, taskText: "Лёгкий бег" },
      { date: "2026-02-02", sessionOrder: 2, taskText: "Темповый бег" },
    ]);
  });

  it("отклоняет лист с более чем 10 000 строк до разбора записей", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Дневник");
    addDiaryHeader(sheet);
    sheet.getRow(10_002).values = ["01.01.2026", "Run"];
    await expect(parseDiaryWorkbook(await writeWorkbookBuffer(workbook))).rejects.toMatchObject({
      status: 400,
      message: "Файл содержит больше 10 000 строк. Разделите его на части",
    });
  });

  it("должен выбирать лист, который начинается с Дневник, и парсить дневниковые поля", async () => {
    const workbook = new ExcelJS.Workbook();
    const exampleSheet = workbook.addWorksheet("Пример дневника и отчёта");
    addDiaryHeader(exampleSheet);
    exampleSheet.addRow(["01.01.2026(Чт)", "Пример"]);

    const diarySheet = workbook.addWorksheet("Дневник(2026)");
    addDiaryHeader(diarySheet);
    diarySheet.addRow([
      "01.02.2026(Вс)\n\n07:30",
      "10 км(до 22)(пульс)",
      "Б=5:00\n10 км: 50:00",
      "Бежалось хорошо",
      "8-9-7",
      "",
      "",
      "",
      "",
      "07:30",
      "70,1; 69,8",
      "мфр, баня",
      "10,25 км",
    ]);

    const result = await parseDiaryWorkbook(await writeWorkbookBuffer(workbook));

    expect(result.sheetName).toBe("Дневник(2026)");
    expect(result.errors).toEqual([]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      rowNumber: 2,
      sessionOrder: 1,
      date: "2026-02-01",
      startTime: "07:30",
      taskText: "10 км(до 22)(пульс)",
      resultText: "Б=5:00\n10 км: 50:00",
      commentText: "Бежалось хорошо",
      distanceKm: 10.25,
      overallScore: 8,
      functionalScore: 9,
      muscleScore: 7,
      sleepHours: 7.5,
      morningWeightKg: 70.1,
      eveningWeightKg: 69.8,
      hasBath: true,
      hasMfr: true,
      hasMassage: false,
    });
  });

  it("должен предупреждать о несовпадении дня недели и пропускать недельные строки без даты", async () => {
    const workbook = new ExcelJS.Workbook();
    const diarySheet = workbook.addWorksheet("Дневник 2026");
    addDiaryHeader(diarySheet);
    diarySheet.addRow([
      "01.02.2026(Пн)\n\n07:30",
      "10 км",
      "10 км: 50:00",
      "",
      "8-9-7",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "10 км",
    ]);
    diarySheet.addRow(["", "", "", "", "", "", "", "", "", "", "", "", "70 км"]);
    diarySheet.addRow(["", "Есть текст без даты"]);

    const result = await parseDiaryWorkbook(await writeWorkbookBuffer(workbook));

    expect(result.rows).toHaveLength(1);
    expect(result.warnings).toEqual([
      {
        row: 2,
        message: "Дата 2026-02-01 не соответствует дню недели «Пн».",
      },
    ]);
    expect(result.errors).toEqual([{ row: 4, message: "Некорректная дата" }]);
  });

  it("должен распознавать время старта без пробела и в скобках", async () => {
    const workbook = new ExcelJS.Workbook();
    const diarySheet = workbook.addWorksheet("Дневник 2026");
    addDiaryHeader(diarySheet);
    diarySheet.addRow(["01.02.2026(Вс)07:30", "10 км"]);
    diarySheet.addRow(["02.02.2026(Пн)(8:05)", "8 км"]);
    diarySheet.addRow(["03.02.2026(Вт) (19:45)", "12 км"]);

    const result = await parseDiaryWorkbook(await writeWorkbookBuffer(workbook));

    expect(result.errors).toEqual([]);
    expect(result.rows.map((row) => row.startTime)).toEqual(["07:30", "08:05", "19:45"]);
  });

  it("должен распознавать оценку тренировки с разными разделителями", async () => {
    const workbook = new ExcelJS.Workbook();
    const diarySheet = workbook.addWorksheet("Дневник 2026");
    addDiaryHeader(diarySheet);
    diarySheet.addRow(["01.02.2026(Вс)", "10 км", "", "", "9 - 9  - 9"]);
    diarySheet.addRow(["02.02.2026(Пн)", "8 км", "", "", "8/7/6"]);
    diarySheet.addRow(["03.02.2026(Вт)", "12 км", "", "", "10 | 9 | 8"]);
    diarySheet.addRow(["04.02.2026(Ср)", "6 км", "", "", "7 6 5"]);
    diarySheet.addRow(["05.02.2026(Чт)", "6 км", "", "", "7—6—5"]);

    const result = await parseDiaryWorkbook(await writeWorkbookBuffer(workbook));

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(
      result.rows.map((row) => [row.overallScore, row.functionalScore, row.muscleScore])
    ).toEqual([
      [9, 9, 9],
      [8, 7, 6],
      [10, 9, 8],
      [7, 6, 5],
      [7, 6, 5],
    ]);
  });

  it("должен распознавать колонку восстановления по заголовку Восстановление", async () => {
    const workbook = new ExcelJS.Workbook();
    const diarySheet = workbook.addWorksheet("Дневник 2026");
    diarySheet.addRow([
      "Дата",
      "Задание",
      "Результат",
      "Комментарий",
      "Оценка",
      "Сон",
      "Вес",
      "Восстановление",
    ]);
    diarySheet.addRow(["01.02.2026(Вс)", "10 км", "", "", "", "07:30", "70.1", "баня, мфр"]);

    const result = await parseDiaryWorkbook(await writeWorkbookBuffer(workbook));

    expect(result.errors).toEqual([]);
    expect(result.rows[0]).toMatchObject({
      sleepHours: 7.5,
      morningWeightKg: 70.1,
      hasBath: true,
      hasMfr: true,
      hasMassage: false,
    });
  });

  it("должен возвращать понятную ошибку, если лист дневника отсутствует", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("План");
    addDiaryHeader(sheet);

    await expect(parseDiaryWorkbook(await writeWorkbookBuffer(workbook))).rejects.toThrow(
      "Не найден лист дневника"
    );
  });
});
