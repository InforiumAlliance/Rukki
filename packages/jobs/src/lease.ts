export interface JobLease {
  jobId: string;
  nodeId: string;
  fencingToken: number;
  attempt: number;
  leaseExpiresAt: string;
  heartbeatAt: string;
}

export interface LeaseDecision {
  allowed: boolean;
  reason: "valid" | "wrong_owner" | "stale_token" | "expired";
}

export function checkLease(
  currentLease: JobLease | null,
  workerNodeId: string,
  workerFencingToken: number,
  now: Date = new Date(),
): LeaseDecision {
  if (currentLease === null) {
    return { allowed: false, reason: "expired" };
  }
  if (currentLease.nodeId !== workerNodeId) {
    return { allowed: false, reason: "wrong_owner" };
  }
  if (currentLease.fencingToken !== workerFencingToken) {
    return { allowed: false, reason: "stale_token" };
  }
  const expiresAt = new Date(currentLease.leaseExpiresAt);
  if (expiresAt.getTime() <= now.getTime()) {
    return { allowed: false, reason: "expired" };
  }
  return { allowed: true, reason: "valid" };
}

export function isStaleFencingToken(candidateToken: number, currentToken: number): boolean {
  return candidateToken < currentToken;
}
