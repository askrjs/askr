export interface ResponseDistributionRow {
  readonly id: string;
  readonly latencyBand: string;
  readonly requests: number;
  readonly description: string;
}

export interface RouteWorkloadRow {
  readonly id: string;
  readonly route: string;
  readonly requests: number;
  readonly description: string;
}

export interface SubsystemMixRow {
  readonly id: string;
  readonly subsystem: string;
  readonly share: number;
  readonly description: string;
}

export interface ReliabilityRow {
  readonly id: string;
  readonly observedAt: Date;
  readonly successRate: number;
  readonly description: string;
}

export function reliabilityDomain(rows: readonly ReliabilityRow[]): [number, number] {
  const minimum = rows.reduce((low, row) => Math.min(low, row.successRate), 100);
  return [Math.max(0, Math.floor(minimum - 0.5)), 100];
}
