"use client";
import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => { Sentry.captureException(error); }, [error]);
  return (
    <html lang="en"><body>
      <main style={{ padding: 32, fontFamily: "system-ui" }}>
        <h1>Something went wrong</h1>
        <p>Please retry. If it persists, contact support@syncbay.app.</p>
        <button onClick={() => window.location.reload()}>Retry</button>
      </main>
    </body></html>
  );
}
