import { SetMetadata, type CustomDecorator } from '@nestjs/common';

export const PUBLIC_KEY = 'rag:public';

/** Marks a controller or route as open (health, metrics): no API key, no rate limit. */
export const Public = (): CustomDecorator => SetMetadata(PUBLIC_KEY, true);
