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

    // Rewrite hostname to www.syncbay.app so Amplify CloudFront accepts the request
    url.hostname = 'www.syncbay.app';

    const newHeaders = new Headers(request.headers);
    // x-forwarded-host is overwritten by Cloudflare on the subrequest to www.syncbay.app.
    // Use x-syncbay-service-host — a custom header CF won't touch — so proxy.ts can route
    // to the correct service. proxy.ts checks this header before x-forwarded-host.
    newHeaders.set('x-syncbay-service-host', originalHost);
    newHeaders.set('x-forwarded-host', originalHost);

    const newRequest = new Request(url.toString(), {
      method: request.method,
      headers: newHeaders,
      body: request.method === 'GET' || request.method === 'HEAD' ? null : request.body,
      redirect: 'manual',
    });

    return fetch(newRequest);
  },
};
