// `GET /api/v1/openapi.json` (TRD §3.4: served only outside production). main.ts builds the document once
// the app is assembled and hands it to OpenApiDocument; until then, and always in production, the route
// answers 404 NOT_FOUND like any unknown path.
import { Controller, Get, Header, Injectable } from '@nestjs/common';
import { ApiExcludeController, type OpenAPIObject } from '@nestjs/swagger';
import { Public } from '../authz/access.decorators.js';
import { DomainError } from '../errors/domain-error.js';
import { OPENAPI_PATH } from './openapi.js';

@Injectable()
export class OpenApiDocument {
  private document: OpenAPIObject | undefined;

  publish(document: OpenAPIObject): void {
    this.document = document;
  }

  current(): OpenAPIObject | undefined {
    return this.document;
  }
}

@ApiExcludeController()
@Controller(OPENAPI_PATH.slice(1))
export class OpenApiController {
  constructor(private readonly document: OpenApiDocument) {}

  @Get()
  @Public()
  @Header('Cache-Control', 'no-store')
  get(): OpenAPIObject {
    const document = this.document.current();
    if (document === undefined) throw new DomainError('NOT_FOUND');
    return document;
  }
}
