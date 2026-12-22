export class IngestionInputError extends Error {
  constructor(readonly code: "invalid_input" | "unsupported_format", message: string) {
    super(message);
    this.name = "IngestionInputError";
  }
}
