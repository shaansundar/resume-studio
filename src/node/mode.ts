/**
 * Local mode (default): one user, files in ~/Resumes, no login, AI through the local claude/agy CLIs.
 * Hosted mode (RESUME_MODE=hosted): many users behind a login, one folder per user, AI through the
 * OpenCode API only. Read lazily, like `resumeHome()`, so tests can switch it per test.
 */
export const isHosted = (): boolean => process.env.RESUME_MODE === 'hosted';
