/**
 * Cloudflare Worker: syncbay-host-proxy
 *
 * Problem: Amplify Gen3 only knows syncbay.app + www.syncbay.app.
 * Any service subdomain (e.g. web-production.syncbay.app) gets HTTP 403
 * from Amplify's CloudFront because it doesn't recognise the Host header.
 *
 * Fix: Rewrite the Host to www.syncbay.app before fetching from origin.
 * Cloudflare will send that Host to Amplify's CloudFront (which accepts it),
 * and proxy.ts reads x-forwarded-host (the original host) for service routing.
 *
 * Deployed via: bash deploy/aws/cf-worker-deploy.sh
 * Route: *syncbay.app/* (zone-level, excludes control-plane hosts via Worker logic)
 */

const CONTROL_PLANE_HOSTS = new Set([
  'syncbay.app',
  'www.syncbay.app',
  'runner.syncbay.app',
  'cname.syncbay.app',
]);

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const originalHost = url.hostname;

    // Pass through control-plane hosts unchanged
    if (CONTROL_PLANE_HOSTS.has(originalHost)) {
      return fetch(request);
    }

    // Rewrite hostname to www.syncbay.app so Amplify CloudFront accepts the request.
    url.hostname = 'www.syncbay.app';
    // Encode original host in a query param — CloudFront always forwards query params,
    // whereas request headers may be stripped/overwritten by the CF edge pipeline.
    // proxy.ts reads __sb_host and strips it before forwarding to the customer's service.
    url.searchParams.set('__sb_host', originalHost);

    const newRequest = new Request(url.toString(), {
      method: request.method,
      headers: request.headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? null : request.body,
      redirect: 'manual',
    });

    return fetch(newRequest);
  },
};
