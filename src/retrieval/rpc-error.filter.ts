import { Catch, Logger, type RpcExceptionFilter } from '@nestjs/common';
import { throwError, type Observable } from 'rxjs';
import { errorMessage } from '../common/errors.js';

export interface RpcErrorPayload {
  readonly status: 'error';
  readonly name: string;
  readonly message: string;
}

/**
 * Nest replaces unknown microservice errors with "Internal server error";
 * this keeps the real message (e.g. "Is Ollama running?") so the gateway can report it.
 */
@Catch()
export class RpcErrorFilter implements RpcExceptionFilter<unknown> {
  private readonly logger = new Logger('RpcErrors');

  catch(exception: unknown): Observable<never> {
    const payload: RpcErrorPayload = {
      status: 'error',
      name: exception instanceof Error ? exception.name : 'Error',
      message: errorMessage(exception),
    };
    this.logger.error(payload.message);
    return throwError(() => payload);
  }
}
