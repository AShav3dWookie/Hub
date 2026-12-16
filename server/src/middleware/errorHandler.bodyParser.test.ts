import { describe, it, expect, vi } from "vitest";
import type { Request, Response } from "express";
import { createErrorHandler } from "./errorHandler.js";
import { createTestDb } from "../testUtils/testDb.js";
import { listLogs } from "../services/serverLogService.js";

/**
 * body-parser's own refusals are the caller's mistake, not the hub's: a body over the limit is a
 * 413 and malformed JSON a 400, never a 500 (which the Jellyfin plugin would retry forever).
 * The errors are shaped as body-parser (via http-errors) raises them.
 */

function mockRes() {
  const res = {} as Response;
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

function bodyParserError(message: string, status: number, type: string): Error {
  return Object.assign(new Error(message), { status, statusCode: status, type, expose: true });
}

const req = { method: "POST", originalUrl: "/api/watches" } as Request;

describe("errorHandler and body-parser", () => {
  it("AC1.7: a body over the limit is a 413 with an error message, and isn't logged as a 500", () => {
    const ctx = createTestDb();
    try {
      const res = mockRes();
      createErrorHandler(ctx.db)(bodyParserError("request entity too large", 413, "entity.too.large"), req, res, vi.fn());
      expect(res.status).toHaveBeenCalledWith(413);
      expect(res.json).toHaveBeenCalledWith({ error: expect.any(String) });
      expect(listLogs(ctx.db, { level: "error" })).toEqual([]);
    } finally {
      ctx.cleanup();
    }
  });

  it("AC1.7: malformed JSON is a 400 with an error message, and isn't logged as a 500", () => {
    const ctx = createTestDb();
    try {
      const res = mockRes();
      const err = Object.assign(new SyntaxError("Unexpected end of JSON input"), {
        status: 400,
        statusCode: 400,
        type: "entity.parse.failed",
        expose: true,
        body: '{"eventKey": ',
      });
      createErrorHandler(ctx.db)(err, req, res, vi.fn());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: expect.any(String) });
      expect(listLogs(ctx.db, { level: "error" })).toEqual([]);
    } finally {
      ctx.cleanup();
    }
  });
});
