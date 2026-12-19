import { Catch, HttpException, HttpStatus, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { errorMessage, InvalidInputError, ProviderError, UnsupportedFileError, VectorStoreError } from './errors.js';

type ErrorClass = abstract new (...args: never[]) => Error;

/** Domain errors → HTTP status. Anything not listed is a 500. */
const STATUS_BY_ERROR: ReadonlyArray<readonly [ErrorClass, HttpStatus]> = [
  [InvalidInputError, HttpStatus.BAD_REQUEST],
  [UnsupportedFileError, HttpStatus.UNSUPPORTED_MEDIA_TYPE],
  [ProviderError, HttpStatus.BAD_GATEWAY],
  [VectorStoreError, HttpStatus.SERVICE_UNAVAILABLE],
];

interface ErrorBody {
  readonly statusCode: number;
  readonly error: string;
  readonly message: string;
}

/** Turns errors into JSON with a readable message, e.g. "Is Ollama running?" instead of a bare 500. */
@Catch()
export class AppErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const body = this.toBody(exception);
    if (body.statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) this.logger.error(body.message);
    response.status(body.statusCode).json(body);
  }

  private toBody(exception: unknown): ErrorBody {
    if (exception instanceof HttpException) {
      return { statusCode: exception.getStatus(), error: exception.name, message: exception.message };
    }
    const status =
      STATUS_BY_ERROR.find(([type]) => exception instanceof type)?.[1] ?? HttpStatus.INTERNAL_SERVER_ERROR;
    const name = exception instanceof Error ? exception.name : 'Error';
    return { statusCode: status, error: name, message: errorMessage(exception) };
  }
}
