# Emochipk prebuilt image (Syncbay Actions workaround)

MSNS-DEV/emochipk is public but neither Jarvis nor Sarah can write to it
(403), so the image build runs from the Syncbay repo instead:

1. `emochipk-prebuilt.yml` in this folder is the exact workflow. It must
   live at `.github/workflows/emochipk-prebuilt.yml` in H410M-H/syncbay to
   run. The GitHub App used by Jarvis lacks workflow-file permission
   (contents PUT and git/trees POST both return
   `403 Resource not accessible by integration`), so a human with repo
   write access must copy this file to that path once, or grant the App
   workflows permission.
2. On merge to main (paths filter) or manual workflow_dispatch, it checks
   out MSNS-DEV/emochipk at the exact commit input (default
   50d3fb8e6b2659bac95bc77f63ca52ddfe5b1c97), verifies HEAD, builds
   linux/amd64 with `Dockerfile` in this folder, pushes
   `ghcr.io/h410m-h/emochipk:<commit>` and prints the digest in the run
   summary.
3. Deploy `ghcr.io/h410m-h/emochipk@sha256:<digest>` via Syncbay's
   prebuilt-image source type. Mutable tags are rejected by design.

No secrets beyond the workflow GITHUB_TOKEN (packages: write). Build-time
DATABASE_URL/DIRECT_URL/auth values in the Dockerfile are placeholders;
runtime values are injected by Syncbay.
