/**
 * Typed API client for Hosorter.
 * - Always sends HttpOnly cookies (credentials: 'include')
 * - Always attaches X-Requested-With: Hosorter for CSRF verification
 * - Never stores auth tokens in localStorage or sessionStorage
 */
export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  hospitalId?: string | null;
  isFormData?: boolean;
}

export async function apiRequest<T = any>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'Hosorter',
  };

  if (options.hospitalId) {
    headers['X-Hospital-Id'] = options.hospitalId;
  }

  let fetchBody: BodyInit | undefined;
  if (options.body !== undefined) {
    if (options.isFormData && options.body instanceof FormData) {
      fetchBody = options.body;
    } else {
      headers['Content-Type'] = 'application/json';
      fetchBody = JSON.stringify(options.body);
    }
  }

  const res = await fetch(path, {
    method: options.method || 'GET',
    credentials: 'include',
    headers,
    body: fetchBody,
  });

  const contentType = res.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await res.json() : null;

  if (!res.ok) {
    throw new ApiError(
      payload?.error || `Request failed with status ${res.status}`,
      res.status,
      payload?.code
    );
  }

  return payload as T;
}
