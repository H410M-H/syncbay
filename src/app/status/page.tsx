import type { Metadata } from "next";
import { StatusPageClient } from "./StatusClient";

export const metadata: Metadata = {
  title: "Syncbay Status",
};

export default function StatusPage() {
  return <StatusPageClient />;
}
