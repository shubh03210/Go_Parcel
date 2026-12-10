// A pino destination that keeps every JSON line, for tests that inspect log output.
export interface CapturedLogs {
  readonly stream: { write(line: string): void };
  lines(): Record<string, unknown>[];
  text(): string;
  clear(): void;
}

export function captureLogs(): CapturedLogs {
  const raw: string[] = [];
  return {
    stream: {
      write(line: string) {
        raw.push(line);
      },
    },
    lines: () => raw.map((l) => JSON.parse(l) as Record<string, unknown>),
    text: () => raw.join(''),
    clear: () => {
      raw.length = 0;
    },
  };
}
