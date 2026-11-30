import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbSelectMock, dbUpdateMock, dbDeleteMock, dbTransactionMock } = vi.hoisted(() => {
  return {
    dbSelectMock: vi.fn(),
    dbUpdateMock: vi.fn(),
    dbDeleteMock: vi.fn(),
    dbTransactionMock: vi.fn(),
  };
});

vi.mock("@/server/db/client", () => {
  return {
    db: {
      select: dbSelectMock,
      update: dbUpdateMock,
      delete: dbDeleteMock,
      transaction: dbTransactionMock,
    },
  };
});

import {
  deleteVerificationTokenById,
  getUserByEmail,
  markEmailVerifiedById,
  resetUserPassword,
} from "@/server/auth";

describe("server/auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("getUserByEmail должен возвращать пользователь когда найден", async () => {
    const user = {
      id: 1,
      email: "user@example.com",
    };
    const whereMock = vi.fn().mockResolvedValue([user]);
    const fromMock = vi.fn(() => {
      return {
        where: whereMock,
      };
    });
    dbSelectMock.mockReturnValue({
      from: fromMock,
    });

    const result = await getUserByEmail("user@example.com");

    expect(result).toEqual(user);
    expect(dbSelectMock).toHaveBeenCalledTimes(1);
  });

  it("getUserByEmail должен возвращать null когда пользователь отсутствует", async () => {
    const whereMock = vi.fn().mockResolvedValue([]);
    const fromMock = vi.fn(() => {
      return {
        where: whereMock,
      };
    });
    dbSelectMock.mockReturnValue({
      from: fromMock,
    });

    const result = await getUserByEmail("missing@example.com");

    expect(result).toBeNull();
  });

  it.each([true, false])("отзывает ссылки только после погашения токена: %s", async (available) => {
    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn(() => {
      return {
        where: whereMock,
      };
    });
    dbUpdateMock.mockReturnValue({
      set: setMock,
    });
    const forUpdate = vi.fn().mockResolvedValue([{ id: 10 }]);
    const returning = vi.fn().mockResolvedValue(available ? [{ id: 7 }] : []);
    const deleteWhere = vi
      .fn<(...args: Parameters<PgDialect["sqlToQuery"]>) => unknown>()
      .mockReturnValueOnce({ returning })
      .mockResolvedValueOnce(undefined);
    dbTransactionMock.mockImplementation(async (callback) =>
      callback({
        select: () => ({ from: () => ({ where: () => ({ for: forUpdate }) }) }),
        delete: () => ({ where: deleteWhere }),
        update: dbUpdateMock,
      })
    );

    await expect(resetUserPassword(10, "user@example.com", 7, "hash-123")).resolves.toBe(available);
    expect(forUpdate).toHaveBeenCalledWith("update");
    expect(deleteWhere).toHaveBeenCalledTimes(available ? 2 : 1);
    const dialect = new PgDialect();
    expect(dialect.sqlToQuery(deleteWhere.mock.calls[0][0])).toMatchObject({
      sql:
        '("verification_tokens"."id" = $1 and "verification_tokens"."identifier" = $2 and ' +
        '"verification_tokens"."type" = $3 and "verification_tokens"."expires" > $4)',
      params: [7, "user@example.com", "reset-password", expect.any(String)],
    });
    if (!available) {
      expect(dbUpdateMock).not.toHaveBeenCalled();
      return;
    }

    expect(dialect.sqlToQuery(deleteWhere.mock.calls[1][0])).toMatchObject({
      sql: '("verification_tokens"."identifier" = $1 and "verification_tokens"."type" = $2)',
      params: ["user@example.com", "reset-password"],
    });
    expect(dbUpdateMock).toHaveBeenCalledTimes(1);
    expect(setMock).toHaveBeenCalledWith({
      passwordHash: "hash-123",
      passwordChangedAt: expect.anything(),
    });
    expect(whereMock).toHaveBeenCalledTimes(1);
  });

  it("markEmailVerifiedById должен устанавливать emailVerified дата", async () => {
    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn(() => {
      return {
        where: whereMock,
      };
    });
    dbUpdateMock.mockReturnValue({
      set: setMock,
    });

    await markEmailVerifiedById(7);

    expect(dbUpdateMock).toHaveBeenCalledTimes(1);
    expect(setMock).toHaveBeenCalledWith(
      expect.objectContaining({
        emailVerified: expect.any(Date),
      })
    );
    expect(whereMock).toHaveBeenCalledTimes(1);
  });

  it("deleteVerificationTokenById должен удалять токен по id", async () => {
    const whereMock = vi.fn().mockResolvedValue(undefined);
    dbDeleteMock.mockReturnValue({
      where: whereMock,
    });

    await deleteVerificationTokenById(99);

    expect(dbDeleteMock).toHaveBeenCalledTimes(1);
    expect(whereMock).toHaveBeenCalledTimes(1);
  });
});
