import { status as GrpcStatus } from '@grpc/grpc-js';
import { Catch, Logger, type RpcExceptionFilter } from '@nestjs/common';
import { throwError, type Observable } from 'rxjs';
import { errorMessage, InvalidInputError } from '../common/errors.js';

export interface RpcErrorPayload {
  readonly status: 'error';
  /** gRPC status code; ignored by the TCP transport. */
  readonly code: GrpcStatus;
  readonly name: string;
  readonly message: string;
}

/**
 * Nest replaces unknown microservice errors with "Internal server error";
 * this keeps the real message (e.g. "Is Ollama running?") so the gateway can
 * report it, and gives gRPC a meaningful status code.
 */
@Catch()
export class RpcErrorFilter implements RpcExceptionFilter<unknown> {
  private readonly logger = new Logger('RpcErrors');

  catch(exception: unknown): Observable<never> {
    const payload: RpcErrorPayload = {
      status: 'error',
      code: exception instanceof InvalidInputError ? GrpcStatus.INVALID_ARGUMENT : GrpcStatus.INTERNAL,
      name: exception instanceof Error ? exception.name : 'Error',
      message: errorMessage(exception),
    };
    this.logger.error(payload.message);
    return throwError(() => payload);
  }
}
