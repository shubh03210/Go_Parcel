// Master-data routes (network spec §10.1, OP-4; ROUTE-001, ROUTE-002): signed-in users read the cities for the parcel
// form and the places for trip stops. Behind the access route guard (SUSPENDED → ACCOUNT_SUSPENDED).
//   GET /api/v1/cities?pilotOnly=true      active cities, by name
//   GET /api/v1/places?cityId=&type=       active places (public meeting points only)
import {
  type CityListResponse,
  cityListQuerySchema,
  cityListSchema,
  type PlaceListResponse,
  placeListQuerySchema,
  placeListSchema,
} from '@goparcel/contracts';
import { Controller, Get, Header, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../../platform/authz/index.js';
import { AccountStatusGuard } from '../../../access/contracts/index.js';
import { MasterData } from '../application/master-data.js';

class CityListQueryDto extends createZodDto(cityListQuerySchema) {}
class CityListDto extends createZodDto(cityListSchema) {}
class PlaceListQueryDto extends createZodDto(placeListQuerySchema) {}
class PlaceListDto extends createZodDto(placeListSchema) {}

@ApiTags('network')
@Controller('api/v1/cities')
@UseGuards(AccountStatusGuard)
export class CitiesController {
  constructor(private readonly masterData: MasterData) {}

  @Get()
  @User()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ operationId: 'listCities', summary: 'Active cities of the master list' })
  @ApiOkResponse({ type: CityListDto })
  list(@Query() query: CityListQueryDto): Promise<CityListResponse> {
    return this.masterData.cities(query.pilotOnly === 'true');
  }
}

@ApiTags('network')
@Controller('api/v1/places')
@UseGuards(AccountStatusGuard)
export class PlacesController {
  constructor(private readonly masterData: MasterData) {}

  @Get()
  @User()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listPlaces',
    summary: 'Active stations, bus stands and public meeting points, by city and type',
  })
  @ApiOkResponse({ type: PlaceListDto })
  list(@Query() query: PlaceListQueryDto): Promise<PlaceListResponse> {
    return this.masterData.places(query);
  }
}
