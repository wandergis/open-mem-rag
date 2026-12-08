export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export const consoleLogger: Logger = {
  debug(message, meta) {
    if (process.env.LOG_LEVEL === "debug") console.debug(`[debug] ${message}`, meta ?? "");
  },
  info(message, meta) {
    if (process.env.LOG_LEVEL !== "error" && process.env.LOG_LEVEL !== "warn") {
      console.info(`[info] ${message}`, meta ?? "");
    }
  },
  warn(message, meta) {
    console.warn(`[warn] ${message}`, meta ?? "");
  },
  error(message, meta) {
    console.error(`[error] ${message}`, meta ?? "");
  }
};

export const silentLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {}
};