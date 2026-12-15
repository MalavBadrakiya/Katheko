# Kathēkō public site

The assembled site serves the homepage and download information at `/`, the three-tier comparison at `/pricing/`, and the vanilla app and support pages below `/app/`. The Cloudflare build exposes an explicit public file list and excludes source SQL, test scripts and provider configuration files.

From `katheko-webapp`, assemble the site with `node website/build.mjs`. For a sample-only review, use `node website/build.mjs /private/tmp/katheko-demo --demo` and start a loopback static server from that output directory. The demo includes temporary sample messages and no Supabase client configuration. The main build uses the existing public Supabase client configuration.

The proposed host is a Cloudflare assets-only Worker. From this directory, deploy the reviewed output with `cf deploy ./dist` after staging and domain approval. The current Cloudflare configuration defines routing behaviour and no custom domain trigger. See the Katheko launch decisions in the project docs for staging, Auth callbacks, rollback and the commercial decisions.
