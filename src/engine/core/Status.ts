/** HTTP status codes as the engine uses them, and what counts as a failure (blueprint 2.1). */
export const Status = {
  Ok: 200,
  MovedPermanently: 301, Found: 302,
  BadRequest: 400, Unauthorized: 401, Forbidden: 403, NotFound: 404, MethodNotAllowed: 405, Conflict: 409, TooManyRequests: 429,
  ServerError: 500, Unavailable: 503, Timeout: 504,
} as const;
export type Status = (typeof Status)[keyof typeof Status];

export type StatusClass = '2xx' | '3xx' | '4xx' | '5xx';
export const statusClass = (status: Status): StatusClass => `${Math.floor(status / 100)}xx` as StatusClass;

/** Availability counts 5xx, timeouts and shed 429s. Other 4xx count only on endpoints the brief lists as functional requirements. */
export const isFailure = (status: Status, functionalEndpoint = false): boolean =>
  status >= 500 || status === Status.TooManyRequests || (functionalEndpoint && status >= 400);

/** "GET /users/{id}" → ["GET", "/users/{id}"]. A label with no method is all path. */
export const splitEndpoint = (endpoint: string): [method: string, path: string] => {
  const space = endpoint.indexOf(' ');
  return space < 0 ? ['', endpoint] : [endpoint.slice(0, space), endpoint.slice(space + 1)];
};
