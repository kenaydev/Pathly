export class ServiceError extends Error {
  constructor(message, status = 0) { super(message); this.status = status; }
}

export async function getJson(url, { service, body, timeout = 30000 } = {}) {
  let res;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(timeout),
      ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ServiceError(`${service} no responde. Comprueba la conexión y vuelve a intentarlo.`);
  }
  const data = await res.json().catch(() => null);
  if (res.ok && data) return data;
  if (service === 'TomTom' && [401, 403].includes(res.status)) throw new ServiceError('TomTom ha rechazado la clave. Revísala en Ajustes.', res.status);
  if (res.status === 429) throw new ServiceError(`Se ha alcanzado el límite de uso de ${service}. Espera un poco y repite.`, 429);
  const detail = data?.detailedError?.message || data?.error?.description || data?.error;
  throw new ServiceError(`${service} no ha podido responder${typeof detail === 'string' ? `: ${detail}` : ` (error ${res.status})`}.`, res.status);
}
