/**
 * What the Bosch cloud client logs through. lib/bacon/ has no Homey imports;
 * the app adapts Homey's `log`/`error` to this shape (lib/homey/logger.ts).
 */
export interface Logger {
  debug(...parts: unknown[]): void;
  info(...parts: unknown[]): void;
  warn(...parts: unknown[]): void;
  error(...parts: unknown[]): void;
}
