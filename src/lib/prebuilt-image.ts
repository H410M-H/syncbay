/** Digest-pinned prebuilt OCI image reference validation (mirror of runner/src/prebuilt-image.ts). */
export function isDigestPinnedImageRef(input: unknown): input is string {
  if (typeof input !== "string") return false;
  const ref = input.trim();
  if (/[\s;`$|&><'"\\]/.test(ref) || ref.startsWith("-")) return false;
  const at = ref.lastIndexOf("@");
  if (at < 1) return false;
  const repository = ref.slice(0, at).replace(/:[^/:]+$/, "");
  return /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+$/.test(repository) && /^sha256:[0-9a-f]{64}$/.test(ref.slice(at + 1));
}
