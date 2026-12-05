import { RouteGenericInterface } from 'fastify';

export interface IdParamRoute extends RouteGenericInterface {
  Params: { id: string };
}

export interface PaginationQueryRoute extends RouteGenericInterface {
  Querystring: {
    page?: string;
    limit?: string;
    sort?: string;
    order?: string;
    search?: string;
  };
}

export interface CleanupOldMachinesBodyRoute extends RouteGenericInterface {
  Body: {
    daysThreshold?: number;
  };
}

export interface DebugVerifyTokenBodyRoute extends RouteGenericInterface {
  Body: {
    token?: string;
  };
}
