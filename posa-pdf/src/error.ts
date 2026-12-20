export interface Problem {
  file: string;
  line: number;
  message: string;
}

export class Diagnostics {
  readonly errors: Problem[] = [];
  readonly warnings: string[] = [];
  private readonly seenWarnings = new Set<string>();

  error(file: string, line: number, message: string): void {
    this.errors.push({ file, line, message });
  }

  warn(file: string, line: number, message: string): void {
    const text = `${file}:${line}: ${message}`;
    if (this.seenWarnings.has(text)) {
      return;
    }
    this.seenWarnings.add(text);
    this.warnings.push(text);
  }

  get hasErrors(): boolean {
    return this.errors.length > 0;
  }

  report(): void {
    for (const warning of this.warnings) {
      console.warn(`Warning: ${warning}`);
    }
    for (const error of this.errors) {
      console.error(`${error.file}:${error.line}: ${error.message}`);
    }
  }
}
