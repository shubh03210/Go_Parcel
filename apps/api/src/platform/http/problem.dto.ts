import { problemDetailsSchema } from '@goparcel/contracts';
import { createZodDto } from 'nestjs-zod';

/** OpenAPI component for problem+json error bodies. */
export class ProblemDto extends createZodDto(problemDetailsSchema) {}
