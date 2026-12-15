import { Router } from "express";
import type { AppDb } from "../db/client.js";
import { config } from "../config.js";
import { localTime } from "../lib/localClock.js";
import { todayTodoActionSchema } from "../lib/validation.js";
import { doneToday, skipToday, todayPick } from "../services/todoPickService.js";

/**
 * The day's one thing to do (todoPickService). Online-only: the Today card hides offline, and the
 * notification's Done / Skip open the To-do screen when this can't be reached.
 */
export function createTodoRouter(db: AppDb, now: () => Date = () => new Date()): Router {
  const router = Router();
  const today = () => localTime(now(), config.notifyTimezone).dateISO;

  router.get("/today", (_req, res) => {
    res.json(todayPick(db, today()));
  });

  router.post("/today/done", (req, res) => {
    const { itemId } = todayTodoActionSchema.parse(req.body);
    res.json(doneToday(db, today(), itemId));
  });

  router.post("/today/skip", (req, res) => {
    const { itemId } = todayTodoActionSchema.parse(req.body);
    res.json(skipToday(db, today(), itemId));
  });

  return router;
}
