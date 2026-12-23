// Web stand-in for expo-task-manager: background tasks are phone-only.
export function defineTask(_name: string, _fn: unknown): void {}
export async function isTaskRegisteredAsync(_name: string): Promise<boolean> {
  return false;
}
export async function unregisterTaskAsync(_name: string): Promise<void> {}
