// Kernel metrics (platform spec §9.3): CloudWatch Embedded Metric Format, one JSON line per value on stdout,
// namespace GoParcel. Until AWS (P10-00a) the lines are only in the log stream; CloudWatch turns them into
// metrics without an agent once the processes run there.
import { Inject, Injectable, Optional } from '@nestjs/common';
import { Clock } from '../clock/clock.js';

export const METRICS_NAMESPACE = 'GoParcel';
export type MetricUnit = 'Milliseconds' | 'Seconds' | 'Count' | 'None';

/** Where EMF lines go; tests replace it. */
export const METRICS_SINK = Symbol('METRICS_SINK');
export type MetricsSink = (line: string) => void;

/**
 * EMF's key for the metric list. Written as a computed key on purpose: TypeScript 7 renames a plain
 * `Metrics:` key inside the decorated class `Metrics` to `Metrics_1` when it emits CommonJS.
 */
const EMF_METRICS_KEY = 'Metrics';

const stdoutSink: MetricsSink = (line) => {
  process.stdout.write(`${line}\n`);
};

@Injectable()
export class Metrics {
  private readonly sink: MetricsSink;

  constructor(
    private readonly clock: Clock,
    @Optional() @Inject(METRICS_SINK) sink?: MetricsSink,
  ) {
    this.sink = sink ?? stdoutSink;
  }

  /** One value with its dimensions (all strings; keep them few and low-cardinality). */
  emit(
    name: string,
    value: number,
    unit: MetricUnit,
    dimensions: Readonly<Record<string, string>> = {},
  ): void {
    if (!Number.isFinite(value)) return;
    const keys = Object.keys(dimensions);
    this.sink(
      JSON.stringify({
        _aws: {
          Timestamp: this.clock.now().getTime(),
          CloudWatchMetrics: [
            {
              Namespace: METRICS_NAMESPACE,
              Dimensions: [keys],
              [EMF_METRICS_KEY]: [{ Name: name, Unit: unit }],
            },
          ],
        },
        ...dimensions,
        [name]: value,
      }),
    );
  }
}
