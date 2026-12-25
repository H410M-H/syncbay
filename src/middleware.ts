export { proxy as middleware } from "./proxy";

export const config = {
  runtime: "nodejs",
  // Run on control-plane hosts too: proxy pass-through sets x-pathname, which
  // the dashboard layout uses for the unauthenticated sign-in callbackUrl.
  // A host-conditional matcher here would need to be the only matcher —
  // matchers are OR-ed, so pairing one with a catch-all defeats the exclusion.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
