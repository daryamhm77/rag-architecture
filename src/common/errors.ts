/** An external model API (Ollama, a cloud LLM) failed or answered in an unexpected shape. */
export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`[${provider}] ${message}`, options);
    this.name = 'ProviderError';
  }
}

/** The vector database refused an operation or is unreachable. */
export class VectorStoreError extends Error {
  constructor(
    readonly store: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`[${store}] ${message}`, options);
    this.name = 'VectorStoreError';
  }
}

/** The uploaded file has a type the parser cannot read. */
export class UnsupportedFileError extends Error {
  constructor(readonly fileName: string, readonly supported: readonly string[]) {
    super(`Unsupported file "${fileName}". Supported: ${supported.join(', ')}`);
    this.name = 'UnsupportedFileError';
  }
}

/** The request body is missing a field or has the wrong type. */
export class InvalidInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidInputError';
  }
}

export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
