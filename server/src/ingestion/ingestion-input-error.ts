export class IngestionInputError extends Error {
  constructor(readonly code: "invalid_input" | "unsupported_format" | "too_large", message: string) {
    super(message);
    this.name = "IngestionInputError";
  }
}
