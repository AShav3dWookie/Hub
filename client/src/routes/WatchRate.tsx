/**
 * `/watches/:id`: rate one watch. Poster, title, year and watched date; where it will log ("Logs
 * to: <entity>" or "New: <title>") with **Change…**; stars; **Log**, **Log without rating** and
 * **Don't log**, each returning to `/watches`. A watch that is no longer pending shows its outcome
 * instead of the buttons. Holds a draft, so it calls `useUnsavedChanges`.
 */
export function WatchRate(): JSX.Element {
  throw new Error("not implemented");
}
