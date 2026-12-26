# S.A.G.E Mumbai Edge Relay v2.4 (Vercel Edge Runtime · `bom1`)

Pure Edge Runtime Mumbai India Relay — removes Node.js Serverless (`api/relay.js`) so heavy video segments do not burn Vercel's 10 GB Serverless Fast Origin Transfer limit.

## Deploy on Vercel (30 Seconds)
1. Upload `api/proxy.js`, `vercel.json`, `package.json`, `README.md` to your GitHub repo (delete old `api/relay.js` if present).
2. In **Vercel -> Project Settings -> Environment Variables**, set:
   - `RELAY_SECRET` = *(exact same value as `MSM_RELAY_KEY` in GitHub Secrets)*
3. Redeploy on Vercel.
4. Open `https://<your-project>.vercel.app/health` -> should show:
   `"ok": true, "service": "sage-mumbai-edge-v2.4", "region": "bom1", "runtime": "edge", "secretConfigured": true`
5. Keep this URL ONLY in GitHub `PROXY_BASE` (not in MSM Study Admin Panel) so website viewers don't consume your backup quota.
