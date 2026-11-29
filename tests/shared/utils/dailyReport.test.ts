import { describe, expect, it } from "vitest";
import { buildDailyReportText, type DailyReportDayData } from "@/shared/utils/dailyReport";

describe("shared/utils/dailyReport", () => {
  it("должен возвращать пустую строку, когда day отсутствует", () => {
    expect(
      buildDailyReportText({
        date: "2026-02-09",
        day: null,
      })
    ).toBe("");
  });

  it.each(["Пульс ровный", "Пульс ровный.  "])("формирует отчёт для %j", (commentText) => {
    const day: DailyReportDayData = {
      planEntries: [
        {
          id: 1,
          taskText: "<b>Легкий бег 10 км</b>",
        },
      ],
      workoutReports: [
        {
          planEntryId: 1,
          startTime: "07:15",
          resultText: "10 км за 48:00",
          commentText,
          hasLongBottom: true,
          overallScore: 8,
          functionalScore: 7,
          muscleScore: 6,
          weather: "sunny",
          hasWind: true,
          temperatureC: "-2.34",
          surface: "asphalt",
          shoes: [{ id: 10, name: "Pegasus", mileageKm: "10" }],
        },
      ],
      weightEntries: [{ period: "morning", weightKg: "70.4" }],
      recoveryEntry: {
        hasBath: true,
        hasMfr: false,
        hasMassage: true,
        recoveryOther: "Контрастный душ",
        sleepHours: "7.5",
      },
      status: {
        totalDistanceKm: 10,
      },
      previousEveningWeightKg: "70.8",
    };

    const report = buildDailyReportText({
      date: "2026-02-09",
      day,
    });

    expect(report).toBe(
      [
        "09.02.2026(Пн)",
        "",
        "Легкий бег 10 км",
        "",
        "07:15",
        "",
        "10 км за 48:00",
        "",
        "Пульс ровный. -2.3°C. Солнечно. Ветер. Асфальт. Pegasus",
        "Длинный низ",
        "",
        "8-7-6",
        "",
        "07:30",
        "",
        "70.8; 70.4",
        "",
        "Баня, Массаж, Контрастный душ",
        "",
        "10.00 км",
      ].join("\n")
    );
  });

  it("должен подставлять прочерки при незаполненных данных", () => {
    const day: DailyReportDayData = {
      planEntries: [
        {
          id: 1,
          taskText: "Интервалы",
        },
      ],
      workoutReports: [],
      weightEntries: [],
      recoveryEntry: {
        hasBath: false,
        hasMfr: false,
        hasMassage: false,
        sleepHours: null,
      },
      status: {
        totalDistanceKm: 0,
      },
      previousEveningWeightKg: null,
    };

    const report = buildDailyReportText({
      date: "2026-02-10",
      day,
    });

    expect(report).toContain("10.02.2026(Вт)");
    expect(report).toContain("Интервалы");
    expect(report.match(/^-$/gm)).toHaveLength(6);
  });

  it("не должен выводить null вместо пустого времени старта", () => {
    const day: DailyReportDayData = {
      planEntries: [
        {
          id: 1,
          taskText: "Кросс 10 км",
        },
      ],
      workoutReports: [
        {
          planEntryId: 1,
          startTime: null,
          resultText: "10 км",
          commentText: null,
          hasLongBottom: false,
          overallScore: null,
          functionalScore: null,
          muscleScore: null,
          weather: null,
          hasWind: false,
          temperatureC: null,
          surface: null,
          shoes: [],
        },
      ],
      weightEntries: [],
      recoveryEntry: {
        hasBath: false,
        hasMfr: false,
        hasMassage: false,
        sleepHours: null,
      },
      status: {
        totalDistanceKm: 10,
      },
      previousEveningWeightKg: null,
    };

    const report = buildDailyReportText({
      date: "2026-02-10",
      day,
    });

    expect(report).not.toContain("null");
    expect(report).toContain("Кросс 10 км");
    expect(report).toContain("10 км");
    expect(report).not.toContain("Длинный низ");
    expect(report).not.toContain("Ветер");
  });

  it.each([
    { commentText: null, hasLongBottom: true },
    { commentText: "  ", hasLongBottom: true },
    { commentText: "Легко", hasLongBottom: true },
    { commentText: "Легко.", hasLongBottom: true },
    { commentText: null, hasLongBottom: false },
    { commentText: "Легко", hasLongBottom: false },
  ])("выводит отметку только у выбранной тренировки: %j", ({ commentText, hasLongBottom }) => {
    const workoutReport = {
      planEntryId: 1,
      startTime: null,
      resultText: "10 км",
      commentText,
      hasLongBottom,
      overallScore: null,
      functionalScore: null,
      muscleScore: null,
      weather: null,
      hasWind: null,
      temperatureC: null,
      surface: null,
      shoes: [],
    };
    const report = buildDailyReportText({
      date: "2026-11-02",
      day: {
        planEntries: [
          { id: 1, taskText: "Утренняя тренировка" },
          { id: 2, taskText: "Вечерняя тренировка" },
        ],
        workoutReports: [workoutReport, { ...workoutReport, planEntryId: 2, hasLongBottom: false }],
        weightEntries: [],
        recoveryEntry: {
          hasBath: false,
          hasMfr: false,
          hasMassage: false,
          sleepHours: null,
        },
        status: { totalDistanceKm: 20 },
        previousEveningWeightKg: null,
      },
    });

    expect(report.match(/Длинный низ/g) ?? []).toHaveLength(hasLongBottom ? 1 : 0);
    if (hasLongBottom) {
      const expectedComment = commentText?.trim() ? `${commentText}\nДлинный низ` : "Длинный низ";
      expect(report).toContain(`10 км\n\n${expectedComment}\n\n-`);
      expect(report.split("Вечерняя тренировка")[1]).not.toContain("Длинный низ");
    }
  });
});
