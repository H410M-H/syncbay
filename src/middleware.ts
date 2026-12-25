export { proxy as middleware } from "./proxy";

export const config = {
  runtime: "nodejs",
  // Run on control-plane hosts too: proxy pass-through sets x-pathname, which
  // the dashboard layout uses for the unauthenticated sign-in callbackUrl.
  // A host-conditional matcher here would need to be the only matcher —
  // matchers are OR-ed, so pairing one with a catch-all defeats the exclusion.
  //
  // Do NOT exclude _next/static, _next/image or favicon.ico here: matchers are
  // host-blind, so excluding them also excludes them on customer service hosts
  // (*.syncbay.app / custom domains), where those paths belong to the deployed
  // app, not the control plane. That shipped portfolio pages as unstyled HTML
  // (CSS/JS 404 from the control plane). src/proxy.ts decides per host instead:
  // control-plane and splash assets pass through, ACTIVE service assets are
  // rewritten to the runner upstream like any other app path.
  matcher: ["/:path*"],
};
