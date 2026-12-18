export class BookError extends Error {
  readonly file: string;
  readonly line: number;

  constructor(file: string, line: number, message: string) {
    super(message);
    this.name = "BookError";
    this.file = file;
    this.line = line;
  }
}

export function fail(file: string, line: number, message: string): never {
  throw new BookError(file, line, message);
}
