type PluginLog<Level extends string> = (level: Level, message: string, fields?: Record<string, unknown>) => void;
type LogFields = Record<string, unknown>;
type FailureKind = "network" | "bubble";

interface FailureRecord {
  readonly kind: FailureKind;
  readonly pluginId: unknown;
  readonly host: unknown;
  readonly loggedAt: number;
  readonly skippedLines: number;
}

const repeatWindowMs = 10 * 60_000;
const maxTrackedFailures = 200;
const networkRoutes: readonly unknown[] = ["net.fetch", "net.stream"];
const bubbleRoutes: readonly unknown[] = ["ui.bubble", "ui.alert"];

/**
 * Collapses a plugin's repeated identical network and bubble failures to one
 * line per window. Only these calls are covered: they alone report recoveries,
 * which make the next failure visible again. Everything else passes through.
 */
export function throttleRepeatedPluginFailures<Level extends string>(
  log: PluginLog<Level>,
  now: () => number = () => performance.now(),
): PluginLog<Level> {
  const failures = new Map<string, FailureRecord>();

  return (level, message, fields) => {
    if (!fields) {
      log(level, message, fields);
      return;
    }

    if (message === "plugin js host start") {
      forgetFailures(failures, (failure) => failure.pluginId === fields.pluginId);
      log(level, message, fields);
      return;
    }

    if (message === "plugin network request" && fields.phase === "success") {
      const skippedLines = forgetFailures(failures, (failure) => failure.kind === "network" && failure.pluginId === fields.pluginId && failure.host === fields.host);
      log(level, message, withSkipped(fields, skippedLines));
      return;
    }

    if (message === "plugin bubble recovered") {
      const skippedLines = forgetFailures(failures, (failure) => failure.kind === "bubble" && failure.pluginId === fields.pluginId);
      log(level, message, withSkipped(fields, skippedLines));
      return;
    }

    const kind = failureKind(message, fields);
    if (!kind) {
      log(level, message, fields);
      return;
    }

    const key = JSON.stringify([message, fields.pluginId, fields.route, fields.method, fields.host, fields.phase, fields.reason]);
    const previous = failures.get(key);
    const time = now();
    if (previous && time - previous.loggedAt < repeatWindowMs) {
      failures.set(key, { ...previous, skippedLines: previous.skippedLines + 1 });
      return;
    }

    failures.delete(key);
    evictOldestFailure(failures);
    failures.set(key, { kind, pluginId: fields.pluginId, host: fields.host, loggedAt: time, skippedLines: 0 });
    log(level, message, withSkipped(fields, previous?.skippedLines ?? 0));
  };
}

function failureKind(message: string, fields: LogFields): FailureKind | undefined {
  if (message === "plugin network request") {
    return fields.phase === "fail" || fields.phase === "denied" ? "network" : undefined;
  }
  if (message !== "plugin sdk dispatch failed") return undefined;
  if (networkRoutes.includes(fields.route)) return "network";
  if (bubbleRoutes.includes(fields.route)) return "bubble";
  return undefined;
}

function withSkipped(fields: LogFields, skippedLines: number): LogFields {
  return skippedLines > 0 ? { ...fields, skippedLines } : fields;
}

function forgetFailures(failures: Map<string, FailureRecord>, matches: (failure: FailureRecord) => boolean): number {
  let skippedLines = 0;
  for (const [key, failure] of failures) {
    if (!matches(failure)) continue;
    skippedLines += failure.skippedLines;
    failures.delete(key);
  }
  return skippedLines;
}

function evictOldestFailure(failures: Map<string, FailureRecord>): void {
  if (failures.size < maxTrackedFailures) return;
  const oldest = failures.keys().next().value;
  if (oldest !== undefined) failures.delete(oldest);
}
