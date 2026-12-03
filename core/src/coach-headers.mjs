// Keep static browser policy aligned with the configured remote coach endpoints.
export function renderCoachHeaders(template, config) {
  const origins = new Set();
  for (const target of config.coach?.backends || []) {
    if (target.kind !== 'position-v1' || target.api === null) continue;
    const url = new URL(target.api);
    if (url.protocol !== 'https:' || target.api !== url.origin || url.username || url.password) throw Error('Use an exact HTTPS coach origin.');
    origins.add(url.origin);
  }
  if (!origins.size) return template;
  return template.replace(/connect-src ([^;\n]+)/g, (_match, sources) =>
    'connect-src ' + [...new Set([...sources.trim().split(/\s+/), ...origins])].join(' '));
}
