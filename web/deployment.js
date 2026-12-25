// No checkout or account credentials are accepted from runtime configuration.
export const checkout = null;

export async function configure(appConfig) {
  // Require a fresh release-specific configuration. The server also pins the API in the page policy.
  try {
    const res = await fetch('/config.json', {cache:'no-store', redirect:'error', credentials:'same-origin', signal:AbortSignal.timeout(10000)});
    const cfg = await res.json();
    const tier = cfg.tier;
    if (res.ok && location.protocol === 'https:' && ['test','production'].includes(tier) && res.headers.get('X-EMB-Config') === 'direct-v1' &&
        res.headers.get('Cache-Control') === 'no-store' && cfg.mode === 'direct-v1' &&
        cfg.origin === location.origin && cfg.api === new URL(cfg.api).origin && cfg.api.startsWith('https://') &&
        cfg.pair === res.headers.get('X-EMB-Pair') && tier === res.headers.get('X-EMB-Stage') &&
        /^[a-f0-9]{64}$/.test(cfg.pair) && !/^0+$/.test(cfg.pair) && Object.keys(cfg).sort().join() === 'api,github_url,mode,origin,pair,tier') {
      globalThis.embReleaseQuery = '?release='+cfg.pair+'&stage='+tier;
      globalThis.embProduction = tier === 'production';
      // Capture the expected identity from verified config, never from a reply.
      const verifyReply = response => {
        if (response.headers.get('X-EMB-Pair') !== cfg.pair || response.headers.get('X-EMB-Stage') !== tier)
          throw Error('The service is temporarily unavailable. Please reload and try again.');
      };
      appConfig.github_url = cfg.github_url;
      appConfig.coach = {default:'oci', backends:[
        {id:'oci',label:'Online coach',kind:'position-v1',api:cfg.api,verifyReply}]};
      appConfig.reports = {enabled:true, anonymous:true, verifyReply, api:cfg.api+'/v1/game-report'+globalThis.embReleaseQuery};
      return tier;
    }
  } catch { /* offline board only */ }
}
