export function loadLocalEnv(): void {
  try {
    process.loadEnvFile();
  } catch {
    // Ignore missing .env files and rely on ambient environment variables.
  }
}
