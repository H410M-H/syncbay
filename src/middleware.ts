export { proxy as middleware } from "./proxy";

export const config = {
  runtime: "nodejs",
  matcher: [
    {
      source: "/:path*",
      missing: [
        { type: "host", value: "www.syncbay.app" },
        { type: "host", value: "syncbay.app" },
      ],
    },
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
