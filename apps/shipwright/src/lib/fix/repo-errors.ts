// The error for "we could not read the repo". In its own file so makeFix can catch it without loading the GitHub client
// (a template fix only adds a new file and never reads GitHub).
export const MAX_FILE_BYTES = 300 * 1024;
export const MAX_FILES_READ = 6;

// Carries a status code at most, never text from GitHub or from a file.
export class RepoReadError extends Error {
  status: number | undefined;
  constructor(status?: number) {
    super("We couldn't read your code. Try again.");
    this.name = "RepoReadError";
    this.status = status;
  }
}
