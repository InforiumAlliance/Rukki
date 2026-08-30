import type { JobRecord, JobStatus } from "./jobModel.js";
import type { JobLease } from "./lease.js";

export type StoredJob = JobRecord;

export interface JobStore {
  listJobs(): Promise<StoredJob[]>;
  getJob(jobId: string): Promise<StoredJob | null>;
  saveJob(job: StoredJob): Promise<void>;
  getLease(jobId: string): Promise<JobLease | null>;
  saveLease(lease: JobLease): Promise<void>;
}

export class InMemoryJobStore implements JobStore {
  private jobs = new Map<string, StoredJob>();
  private leases = new Map<string, JobLease>();

  async listJobs(): Promise<StoredJob[]> {
    return [...this.jobs.values()];
  }

  async getJob(jobId: string): Promise<StoredJob | null> {
    return this.jobs.get(jobId) ?? null;
  }

  async saveJob(job: StoredJob): Promise<void> {
    this.jobs.set(job.jobId, { ...job });
  }

  async getLease(jobId: string): Promise<JobLease | null> {
    return this.leases.get(jobId) ?? null;
  }

  async saveLease(lease: JobLease): Promise<void> {
    this.leases.set(lease.jobId, { ...lease });
  }
}

export const EXECUTABLE_STATUSES: readonly JobStatus[] = ["queued", "retrying"];
