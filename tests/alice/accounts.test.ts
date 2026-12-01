import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const aliceAccountMocks = vi.hoisted(() => ({
  dbSelectMock: vi.fn(),
  dbInsertMock: vi.fn(),
  dbDeleteMock: vi.fn(),
}));

vi.mock("@/server/db/client", () => ({
  db: {
    select: aliceAccountMocks.dbSelectMock,
    insert: aliceAccountMocks.dbInsertMock,
    delete: aliceAccountMocks.dbDeleteMock,
  },
}));

import { getUserIdByAliceId, linkAliceAccount } from "@/alice/accounts";

function mockSelectRows(rows: unknown[]) {
  type SqlCondition = Parameters<PgDialect["sqlToQuery"]>[0];
  const whereMock = vi.fn((_condition: SqlCondition): unknown => undefined);
  const limitMock = vi.fn().mockResolvedValue(rows);
  const builder = {
    from: vi.fn(() => builder),
    innerJoin: vi.fn(() => builder),
    where: whereMock,
    limit: limitMock,
  };
  whereMock.mockImplementation(() => builder);

  aliceAccountMocks.dbSelectMock.mockReturnValue(builder);

  return { whereMock };
}

describe("alice/accounts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("должен возвращать только активную связанную учетную запись Алисы", async () => {
    const { whereMock } = mockSelectRows([{ userId: 9, timezone: "Europe/Moscow" }]);

    await expect(getUserIdByAliceId("alice-user-1")).resolves.toEqual({
      userId: 9,
      timezone: "Europe/Moscow",
    });

    const query = new PgDialect().sqlToQuery(whereMock.mock.calls[0][0]);
    expect(query.sql).toContain('"users"."is_active" =');
    expect(query.params).toContain(true);
  });

  it("должен связывать аккаунт Алисы только по коду активного владельца", async () => {
    const { whereMock } = mockSelectRows([{ userId: 9 }]);
    const onConflictDoUpdateMock = vi.fn().mockResolvedValue(undefined);
    const deleteWhereMock = vi.fn().mockResolvedValue(undefined);

    aliceAccountMocks.dbInsertMock.mockReturnValue({
      values: vi.fn(() => ({ onConflictDoUpdate: onConflictDoUpdateMock })),
    });
    aliceAccountMocks.dbDeleteMock.mockReturnValue({ where: deleteWhereMock });

    await expect(linkAliceAccount("alice-user-1", "123456")).resolves.toBe(9);

    const query = new PgDialect().sqlToQuery(whereMock.mock.calls[0][0]);
    expect(query.sql).toContain('"users"."is_active" =');
    expect(query.params).toContain(true);

    vi.clearAllMocks();
    mockSelectRows([]);
    await expect(linkAliceAccount("alice-user-1", "123456")).resolves.toBeNull();
    expect(aliceAccountMocks.dbInsertMock).not.toHaveBeenCalled();
    expect(aliceAccountMocks.dbDeleteMock).not.toHaveBeenCalled();
  });
});
