// Web stand-in for expo-background-task.
export enum BackgroundTaskResult {
  Success = 1,
  Failed = 2,
}
export enum BackgroundTaskStatus {
  Restricted = 1,
  Available = 2,
}
export async function getStatusAsync(): Promise<BackgroundTaskStatus> {
  return BackgroundTaskStatus.Restricted;
}
export async function registerTaskAsync(_name: string, _opts?: unknown): Promise<void> {}
export async function unregisterTaskAsync(_name: string): Promise<void> {}
