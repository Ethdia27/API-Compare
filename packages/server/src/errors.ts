/** An error with an answer for the client. Everything else becomes a 500 without details. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: string[],
  ) {
    super(message);
  }
}

export const notFound = (what: string): HttpError =>
  new HttpError(404, 'not_found', `${what} was not found.`);
export const conflict = (message: string): HttpError => new HttpError(409, 'conflict', message);
export const invalid = (message: string, details?: string[]): HttpError =>
  new HttpError(422, 'invalid', message, details);
